# Horizen OpenFront API

Standalone Horizen-owned API for the OpenFront fork. It is not the official OpenFront API.

## Render environment

Required for the existing guest and join-verification endpoints:
- `API_KEY`: shared secret held only by trusted game-server infrastructure.
- `TURNSTILE_SECRET`: Cloudflare Turnstile secret for the `play.horizensearch.com` site key.
- `JWT_PRIVATE_JWK`: private Ed25519 JWK; keep only in Render secrets.
- `JWT_PUBLIC_JWK`: matching public Ed25519 JWK.
- `REFRESH_SECRET`: random high-entropy cookie-signing secret.

Additional variables for persistent game data:
- `SUPABASE_URL`: dedicated OpenFront Supabase project URL.
- `SUPABASE_SERVICE_ROLE_KEY`: server-only service role key. Never place this in browser code.
- `JWT_ISSUER`: normally `https://api2.horizensearch.com`.
- `JWT_AUDIENCE`: normally `horizensearch.com`.

## Endpoints

- `GET /health`
- `GET /.well-known/jwks.json`
- `POST /auth/refresh`
- `POST /auth/logout`
- `POST /join_verify` (server API key)
- `POST /cluster/checkin` (server API key)
- `GET /cluster.json?site=...`
- `POST /cluster/latest` (server API key)
- `GET /leaderboards?limit=50`
- `GET /players/me` (guest JWT)
- `PUT /players/me` (guest JWT)
- `GET /players/:id/matches`
- `GET /lobbies`
- `PUT /lobbies/:id` (server API key)
- `DELETE /lobbies/:id` (server API key)
- `POST /matches` (server API key; calls the database match-recording function)

## Database setup

Apply `supabase/schema.sql` to a **dedicated OpenFront Supabase project**. It creates player profiles, match history, match participants, lobby records, RLS policies, restricted grants, and an atomic match-recording function.

All tables have RLS enabled. Browser roles receive no direct table access. Only the Render API's service role can access the tables. Match results and lobby writes must be sent by trusted game-server code with the server API key.

## Important limitations

This API provides persistent data endpoints, but does not itself run OpenFront game simulations or create game sockets. The game server must call the lobby and match endpoints from trusted server-side code. Never accept match scores directly from an untrusted browser. The multi-server registry still needs persistent storage before running multiple Render instances.
