import express from "express";
import crypto from "node:crypto";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(express.json({ limit: "32kb" }));

const PORT = Number(process.env.PORT || 10000);
const API_KEY = process.env.API_KEY || "";
const TURNSTILE_SECRET = process.env.TURNSTILE_SECRET || "";
const PUBLIC_JWK = process.env.JWT_PUBLIC_JWK ? JSON.parse(process.env.JWT_PUBLIC_JWK) : null;
const servers = new Map();
const latestBySite = new Map();
const letters = /^[a-z]$/;
const hostname = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;
const commit = /^[a-f0-9]{7,40}$/i;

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
  signingKeyConfigured: Boolean(PUBLIC_JWK),
  registeredServers: servers.size
}));

app.get("/.well-known/jwks.json", (_req, res) => {
  if (!PUBLIC_JWK) return res.status(503).json({ error: "signing_key_not_configured" });
  res.set("Cache-Control", "public, max-age=300");
  res.json({ keys: [PUBLIC_JWK] });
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

app.get("/users/@me", requireApiKey, (_req, res) => {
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
