import express from "express";
import crypto from "node:crypto";
import { SignJWT, importJWK } from "jose";
import { installGameDataRoutes } from "./game-data.js";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(express.json({ limit: "32kb" }));

const PORT = Number(process.env.PORT || 10000);
const API_KEY = process.env.API_KEY || "";
const REFRESH_SECRET = process.env.REFRESH_SECRET || "";
const TURNSTILE_SECRET = process.env.TURNSTILE_SECRET || "";
const PRIVATE_JWK = process.env.JWT_PRIVATE_JWK ? JSON.parse(process.env.JWT_PRIVATE_JWK) : null;
const PUBLIC_JWK = process.env.JWT_PUBLIC_JWK ? JSON.parse(process.env.JWT_PUBLIC_JWK) : null;
const JWT_ISSUER = process.env.JWT_ISSUER || "https://api2.horizensearch.com";
const JWT_AUDIENCE = process.env.JWT_AUDIENCE || "horizensearch.com";
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || "https://play.horizensearch.com";
const SUPABASE_URL = process.env.SUPABASE_URL || "";
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const REFRESH_COOKIE = "hz_openfront_refresh";
const REFRESH_MAX_AGE = 60 * 60 * 24 * 30;
const servers = new Map();
const latestBySite = new Map();
const letters = /^[a-z]$/;
const hostname = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;
const commit = /^[a-f0-9]{7,40}$/i;

app.use((req, res, next) => {
  const origin = req.get("origin");
  if (origin === ALLOWED_ORIGIN) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Access-Control-Allow-Credentials", "true");
    res.set("Vary", "Origin");
  }
  res.set("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type,Authorization,X-Api-Key");
  res.set("Access-Control-Max-Age", "600");
  if (req.method === "OPTIONS") return res.status(204).end();
  next();
});

function authorized(req) {
  const supplied = req.get("x-api-key") || "";
  if (!API_KEY || supplied.length !== API_KEY.length) return false;
  return crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(API_KEY));
}
function requireApiKey(req, res, next) {
  if (!authorized(req)) return res.status(401).json({ error: "unauthorized" });
  next();
}
function cleanIdentity(username, clanTag) {
  if (typeof username !== "string") return null;
  const name = username.normalize("NFKC").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 24);
  if (name.length < 1) return null;
  let tag = null;
  if (typeof clanTag === "string" && clanTag.trim()) {
    tag = clanTag.normalize("NFKC").replace(/[^a-zA-Z0-9]/g, "").slice(0, 5).toUpperCase() || null;
  }
  return { username: name, clanTag: tag };
}
function cookieValue(req, name) {
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return "";
}
function signRefreshId(id) {
  return crypto.createHmac("sha256", REFRESH_SECRET).update(id).digest("base64url");
}
function validRefreshCookie(value) {
  if (!REFRESH_SECRET || typeof value !== "string") return null;
  const dot = value.lastIndexOf(".");
  if (dot < 1) return null;
  const id = value.slice(0, dot);
  const signature = value.slice(dot + 1);
  if (!/^[0-9a-f-]{36}$/i.test(id) || !signature) return null;
  const expected = Buffer.from(signRefreshId(id));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return null;
  return id;
}
function setRefreshCookie(res, id) {
  const value = id + "." + signRefreshId(id);
  res.set("Set-Cookie", `${REFRESH_COOKIE}=${value}; HttpOnly; Secure; SameSite=None; Path=/; Max-Age=${REFRESH_MAX_AGE}`);
}
function clearRefreshCookie(res) {
  res.set("Set-Cookie", `${REFRESH_COOKIE}=; HttpOnly; Secure; SameSite=None; Path=/; Max-Age=0`);
}
function uuidToSubject(id) {
  return Buffer.from(id.replace(/-/g, ""), "hex").toString("base64url");
}
async function issueGuestJwt(id) {
  if (!PRIVATE_JWK) throw new Error("JWT_PRIVATE_JWK not configured");
  const key = await importJWK(PRIVATE_JWK, "EdDSA");
  return new SignJWT({ role: "guest", provider: "guest" })
    .setProtectedHeader({ alg: "EdDSA", kid: PRIVATE_JWK.kid || "horizen-openfront-1" })
    .setSubject(uuidToSubject(id))
    .setJti(crypto.randomUUID())
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(key);
}
async function verifyTurnstile(token, ip) {
  if (!TURNSTILE_SECRET || typeof token !== "string" || token.length < 10 || token.length > 4096) return false;
  const body = new URLSearchParams({ secret: TURNSTILE_SECRET, response: token });
  if (ip) body.set("remoteip", ip);
  const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(4500)
  });
  if (!response.ok) return false;
  const result = await response.json();
  return result.success === true;
}

app.get("/health", (_req, res) => res.json({
  ok: true,
  service: "horizen-openfront-api",
  turnstileConfigured: Boolean(TURNSTILE_SECRET),
  signingKeyConfigured: Boolean(PRIVATE_JWK && PUBLIC_JWK),
  registeredServers: servers.size
}));

app.get("/.well-known/jwks.json", requireApiKey, (_req, res) => {
  if (!PUBLIC_JWK) return res.status(503).json({ error: "signing_key_not_configured" });
  res.set("Cache-Control", "public, max-age=300");
  res.json({ keys: [{ ...PUBLIC_JWK, alg: "EdDSA", crv: "Ed25519", kty: "OKP" }] });
});

app.post("/auth/refresh", async (req, res) => {
  try {
    if (!REFRESH_SECRET || !PRIVATE_JWK) return res.status(503).json({ error: "guest_auth_not_configured" });
    const existing = cookieValue(req, REFRESH_COOKIE);
    let id = validRefreshCookie(existing);
    if (existing && !id) {
      clearRefreshCookie(res);
      return res.status(401).json({ error: "invalid_refresh_cookie" });
    }
    if (!id) {
      id = crypto.randomUUID();
      setRefreshCookie(res, id);
    }
    const jwt = await issueGuestJwt(id);
    return res.json({ jwt, expiresIn: 3600 });
  } catch (error) {
    console.error("refresh_error", error?.message || "unknown");
    return res.status(500).json({ error: "refresh_failed" });
  }
});

app.post("/auth/logout", (_req, res) => {
  clearRefreshCookie(res);
  res.status(204).end();
});

app.post("/join_verify", requireApiKey, async (req, res) => {
  const { ip, token, username, clanTag, persistentId, mode = "token" } = req.body || {};
  const identity = cleanIdentity(username, clanTag);
  if (!identity) return res.status(200).json({ status: "rejected", reason: "Invalid player name" });
  if (!["token", "readmit", "pass"].includes(mode)) {
    return res.status(400).json({ status: "error", reason: "Unsupported verification mode" });
  }
  if (mode === "pass") {
    return res.status(200).json({ status: "rejected", reason: "Account pass verification is not enabled on Horizen yet" });
  }
  if (mode === "token") {
    const valid = await verifyTurnstile(token, typeof ip === "string" ? ip : "");
    if (!valid) return res.status(200).json({ status: "rejected", reason: "Human verification failed" });
  }
  if (mode === "readmit" && (typeof persistentId !== "string" || persistentId.length > 128)) {
    return res.status(200).json({ status: "rejected", reason: "Invalid reconnect identity" });
  }
  return res.status(200).json({ status: "approved", ...identity });
});

app.post("/cluster/checkin", requireApiKey, (req, res) => {
  const b = req.body || {};
  if (typeof b.site !== "string" || !hostname.test(b.site) ||
      typeof b.host !== "string" || !hostname.test(b.host) ||
      typeof b.letter !== "string" || !letters.test(b.letter) ||
      typeof b.version !== "string" || !commit.test(b.version) ||
      !Number.isInteger(b.numWorkers) || b.numWorkers < 1 || b.numWorkers > 128 ||
      !Number.isInteger(b.liveGames) || b.liveGames < 0) {
    return res.status(400).json({ error: "invalid_checkin" });
  }
  const previous = servers.get(b.letter);
  if (previous && previous.host !== b.host) {
    return res.status(409).json({ reason: "instance letter already belongs to another host", host: previous.host });
  }
  if (!latestBySite.has(b.site)) latestBySite.set(b.site, b.version);
  const state = latestBySite.get(b.site) === b.version ? "open" : "draining";
  servers.set(b.letter, { site: b.site, host: b.host, version: b.version, numWorkers: b.numWorkers, liveGames: b.liveGames, state, seenAt: Date.now() });
  res.json({ state });
});

app.get("/cluster.json", (req, res) => {
  const site = String(req.query.site || "").toLowerCase();
  if (!hostname.test(site)) return res.status(400).json({ error: "invalid_site" });
  const now = Date.now();
  for (const [letter, server] of servers) {
    if (now - server.seenAt > 35000) servers.delete(letter);
  }
  const list = {};
  for (const [letter, server] of servers) {
    if (server.site !== site) continue;
    list[letter] = { host: server.host, numWorkers: server.numWorkers, version: server.version, state: server.state };
  }
  const latest = latestBySite.get(site);
  res.set("Cache-Control", "no-store");
  res.json({ ...(latest ? { latest } : {}), servers: list });
});

app.post("/cluster/latest", requireApiKey, (req, res) => {
  const { site, version } = req.body || {};
  if (typeof site !== "string" || !hostname.test(site) || typeof version !== "string" || !commit.test(version)) {
    return res.status(400).json({ error: "invalid_latest" });
  }
  const found = [...servers.values()].some(s => s.site === site && s.version === version && Date.now() - s.seenAt <= 35000);
  if (!found) return res.status(409).json({ error: "version_has_no_live_server" });
  latestBySite.set(site, version);
  for (const server of servers.values()) {
    if (server.site === site) server.state = server.version === version ? "open" : "draining";
  }
  res.status(204).end();
});

installGameDataRoutes(app, {
  supabaseUrl: SUPABASE_URL,
  serviceKey: SUPABASE_SERVICE_ROLE_KEY,
  publicJwk: PUBLIC_JWK,
  jwtIssuer: JWT_ISSUER,
  jwtAudience: JWT_AUDIENCE,
  apiKey: API_KEY,
});

app.get("/users/@me", (_req, res) => {
  res.status(501).json({ error: "Horizen account linking is not implemented yet" });
});

app.use((_req, res) => res.status(404).json({ error: "not_found" }));
app.use((err, _req, res, _next) => {
  console.error("request_error", err?.message || "unknown");
  res.status(500).json({ error: "internal_error" });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("Horizen OpenFront API listening on", PORT);
});
