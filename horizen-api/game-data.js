import crypto from "node:crypto";
import { importJWK, jwtVerify } from "jose";

const TABLES = {
  players: "openfront_players",
  matches: "openfront_matches",
  matchPlayers: "openfront_match_players",
  lobbies: "openfront_lobbies",
};

function uuidFromSubject(subject) {
  if (typeof subject !== "string") return null;
  let bytes;
  try { bytes = Buffer.from(subject, "base64url"); } catch { return null; }
  if (bytes.length !== 16) return null;
  const hex = bytes.toString("hex");
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

function cleanName(value) {
  if (typeof value !== "string") return null;
  const name = value.normalize("NFKC").replace(/[\\u0000-\\u001f\\u007f]/g, "").trim().slice(0,24);
  return name.length ? name : null;
}

function cleanTag(value) {
  if (typeof value !== "string") return null;
  return value.normalize("NFKC").replace(/[^a-zA-Z0-9]/g, "").slice(0,5).toUpperCase() || null;
}

export function installGameDataRoutes(app, config) {
  const {
    supabaseUrl = "",
    serviceKey = "",
    publicJwk = null,
    jwtIssuer,
    jwtAudience,
    apiKey = "",
  } = config;

  const ready = Boolean(supabaseUrl && serviceKey);
  let verifyKeyPromise;

  async function db(path, options = {}) {
    if (!ready) throw new Error("database_not_configured");
    const response = await fetch(`${supabaseUrl.replace(/\\/$/, "")}/rest/v1/${path}`, {
      ...options,
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
      signal: AbortSignal.timeout(7000),
    });
    const body = await response.text();
    let data = null;
    try { data = body ? JSON.parse(body) : null; } catch { data = body; }
    if (!response.ok) {
      const error = new Error("database_request_failed");
      error.status = response.status;
      error.detail = data?.code || data?.message || "database_error";
      throw error;
    }
    return data;
  }

  function requireServer(req, res, next) {
    const supplied = req.get("x-api-key") || "";
    if (!apiKey || supplied.length !== apiKey.length ||
        !crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(apiKey))) {
      return res.status(401).json({ error: "unauthorized" });
    }
    next();
  }

  async function requirePlayer(req, res, next) {
    try {
      const header = req.get("authorization") || "";
      const token = header.startsWith("Bearer ") ? header.slice(7) : "";
      if (!token || !publicJwk) return res.status(401).json({ error: "authentication_required" });
      verifyKeyPromise ||= importJWK(publicJwk, "EdDSA");
      const key = await verifyKeyPromise;
      const { payload } = await jwtVerify(token, key, { issuer: jwtIssuer, audience: jwtAudience });
      const playerId = uuidFromSubject(payload.sub);
      if (!playerId) return res.status(401).json({ error: "invalid_player_token" });
      req.playerId = playerId;
      next();
    } catch {
      return res.status(401).json({ error: "invalid_player_token" });
    }
  }

  function dbError(res, error) {
    if (error.message === "database_not_configured") {
      return res.status(503).json({ error: "database_not_configured" });
    }
    console.error("game_data_error", error.detail || error.message);
    return res.status(502).json({ error: "database_unavailable" });
  }

  app.get("/leaderboards", async (req, res) => {
    try {
      const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit || "50", 10) || 50));
      const rows = await db(`${TABLES.players}?select=id,username,clan_tag,wins,losses,games_played,total_score,rating&order=rating.desc,wins.desc,total_score.desc&limit=${limit}`);
      res.set("Cache-Control", "public, max-age=15, stale-while-revalidate=30");
      res.json({ players: rows || [] });
    } catch (error) { dbError(res, error); }
  });

  app.get("/players/me", requirePlayer, async (req, res) => {
    try {
      const rows = await db(`${TABLES.players}?id=eq.${req.playerId}&select=id,username,clan_tag,wins,losses,games_played,total_score,rating,created_at,updated_at&limit=1`);
      res.json({ player: rows?.[0] || null });
    } catch (error) { dbError(res, error); }
  });

  app.put("/players/me", requirePlayer, async (req, res) => {
    const username = cleanName(req.body?.username);
    if (!username) return res.status(400).json({ error: "invalid_username" });
    const clanTag = cleanTag(req.body?.clanTag);
    try {
      const rows = await db(`${TABLES.players}?on_conflict=id`, {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=representation" },
        body: JSON.stringify([{ id: req.playerId, username, clan_tag: clanTag, updated_at: new Date().toISOString() }]),
      });
      res.json({ player: rows?.[0] || null });
    } catch (error) {
      if (error.detail === "23505") return res.status(409).json({ error: "username_taken" });
      dbError(res, error);
    }
  });

  app.get("/players/:id/matches", async (req, res) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(400).json({ error: "invalid_player_id" });
    try {
      const rows = await db(`${TABLES.matchPlayers}?player_id=eq.${req.params.id}&select=placement,score,kills,team,match:openfront_matches(id,game_id,map_id,server_host,duration_seconds,finished_at)&order=match_id.desc&limit=25`);
      res.json({ matches: rows || [] });
    } catch (error) { dbError(res, error); }
  });

  app.get("/lobbies", async (req, res) => {
    try {
      const rows = await db(`${TABLES.lobbies}?select=lobby_id,server_host,region,game_mode,map_id,current_players,max_players,status,heartbeat_at&status=in.(waiting,starting,in_progress)&heartbeat_at=gte.${encodeURIComponent(new Date(Date.now()-45000).toISOString())}&order=created_at.desc&limit=100`);
      res.set("Cache-Control", "no-store");
      res.json({ lobbies: rows || [] });
    } catch (error) { dbError(res, error); }
  });

  app.put("/lobbies/:id", requireServer, async (req, res) => {
    const lobbyId = String(req.params.id || "");
    const b = req.body || {};
    if (!/^[a-zA-Z0-9_-]{3,64}$/.test(lobbyId) ||
        typeof b.server_host !== "string" || b.server_host.length > 253 ||
        !Number.isInteger(b.current_players) || b.current_players < 0 ||
        !Number.isInteger(b.max_players) || b.max_players < 1 || b.max_players > 256 ||
        !["waiting","starting","in_progress","finished"].includes(b.status)) {
      return res.status(400).json({ error: "invalid_lobby" });
    }
    try {
      const rows = await db(`${TABLES.lobbies}?on_conflict=lobby_id`, {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=representation" },
        body: JSON.stringify([{
          lobby_id: lobbyId,
          server_host: b.server_host,
          region: typeof b.region === "string" ? b.region.slice(0,32) : null,
          game_mode: typeof b.game_mode === "string" ? b.game_mode.slice(0,32) : "standard",
          map_id: typeof b.map_id === "string" ? b.map_id.slice(0,64) : null,
          current_players: b.current_players,
          max_players: b.max_players,
          status: b.status,
          metadata: b.metadata && typeof b.metadata === "object" && !Array.isArray(b.metadata) ? b.metadata : {},
          heartbeat_at: new Date().toISOString(),
        }]),
      });
      res.json({ lobby: rows?.[0] || null });
    } catch (error) { dbError(res, error); }
  });

  app.delete("/lobbies/:id", requireServer, async (req, res) => {
    if (!/^[a-zA-Z0-9_-]{3,64}$/.test(req.params.id)) return res.status(400).json({ error: "invalid_lobby_id" });
    try {
      await db(`${TABLES.lobbies}?lobby_id=eq.${encodeURIComponent(req.params.id)}`, { method: "DELETE" });
      res.status(204).end();
    } catch (error) { dbError(res, error); }
  });

  app.post("/matches", requireServer, async (req, res) => {
    const match = req.body?.match;
    const players = req.body?.players;
    if (!match || !Array.isArray(players)) return res.status(400).json({ error: "invalid_match_payload" });
    try {
      const result = await db("rpc/openfront_record_match", {
        method: "POST",
        body: JSON.stringify({ p_match: match, p_players: players }),
      });
      res.status(201).json(result);
    } catch (error) { dbError(res, error); }
  });
}
