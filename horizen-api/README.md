# Horizen OpenFront API

Standalone API service intended for Render. It is not the official OpenFront API.

## Environment
- `API_KEY`: shared secret used by game servers.
- `TURNSTILE_SECRET`: Cloudflare Turnstile secret for the site key configured in the client.
- `JWT_PUBLIC_JWK`: public Ed25519 JWK. The corresponding private signing key must be held only by the trusted token issuer; token issuance is not implemented in this initial service.

## Current endpoints
- `GET /health`
- `GET /.well-known/jwks.json`
- `POST /join_verify`
- `POST /cluster/checkin`
- `GET /cluster.json?site=...`
- `POST /cluster/latest`
- `GET /users/@me` (deliberately returns 501 until Horizen account authentication is implemented)

The registry is in-memory, so it resets on service restart and is suitable only for initial integration testing. Do not treat this service as production-ready multiplayer infrastructure.
