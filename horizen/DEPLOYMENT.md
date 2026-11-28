# Horizen deployment work

This directory tracks the Horizen-specific deployment plan without changing OpenFront's game engine or upstream server behavior.

## Intended public routes

- Game client: `https://play.horizensearch.com/openfront`
- Game backend: `https://play-servers.horizensearch.com/openfront`
- Installer: `https://admin-install.horizensearch.com`

## Current deployment boundary

OpenFront is not a static-only application. The repository's production Docker image runs a Node.js server, nginx, a master process, and game workers. It also uses HTTP APIs and WebSockets. A normal Cloudflare Worker cannot run this Docker image or host the existing Node.js cluster.

Cloudflare Workers can host the static client, routing, and internal service bindings. Durable Objects may be useful for a future backend port, but they are not a drop-in replacement for OpenFront's current server. That would require implementing and testing the existing server protocol and worker lifecycle.

The client build now has a preparation step that renders the EJS app shell into static HTML, injects the build asset manifest, and rewrites client asset URLs for the `/openfront` path. It intentionally uses the environment-only shell: the client will need an API that can provide the server list and authentication/JWT services. The build does not pretend those services already exist.

## Static asset hosting

The production artifact contains 2,485 files and is about 884 MB uncompressed. One world-map binary is 50 MB, larger than Cloudflare Workers Static Assets' 25 MiB per-file limit. The preparation script moves that single file into `r2-upload/`; the remaining files stay in `static/`.

The companion `horizen/openfront-static-worker.js` serves the static directory through the Workers `ASSETS` binding and streams the oversized map from the `OPENFRONT_LARGE_ASSETS` R2 binding. The R2 object key must match the path below `r2-upload/`, for example `_assets/maps/world10000/map.<hash>.bin`.

R2 is not enabled on the connected Cloudflare account yet. Do not deploy the asset Worker until a Standard R2 bucket is enabled and bound. The one 50 MB map is comfortably below the published 10 GB-month Standard free storage allowance, but request quotas still apply; $0 is only assured while usage remains inside the free allowance.

The existing `horizenplay` Worker owns `play.horizensearch.com`. Once the static Worker is deployed, the existing Worker will need a small `OPENFRONT_STATIC` service-binding handoff for requests under `/openfront`. That route is deliberately not wired yet, so the current Horizen Play Worker remains unchanged.

## Free-tier constraint

The target is $0/month. Free tiers have quotas and may sleep, throttle, or change. Do not enable paid Cloudflare Workers features, paid containers, or paid external hosting as part of this project without explicit approval. R2 overages are not automatically capped at $0, so monitor usage and involve an account owner/guardian if Cloudflare asks for billing details.

## Build

The repository requires Node.js 24.15.x and npm 12.1.x. Follow the upstream installation instruction:

```bash
npm install --global --ignore-scripts npm@12.1.0
npm run inst
npm run build-prod
node scripts/horizen-prepare-client.mjs static
```

The Vite production build writes the client output to `static/`. The preparation step removes EJS placeholders, writes `manifest.webmanifest`, and moves the oversized world map to `r2-upload/`.

## Licensing and attribution

This fork must preserve OpenFront's AGPL-3.0 source-code obligations and the visible OpenFront contributor notices. The repository's assets have a separate CC BY-SA 4.0 license. Review `LICENSE`, `LICENSE-ASSETS`, and `LICENSING.md` before publishing a modified or hosted version. Do not remove upstream attribution or imply that Horizen owns the original game.
