# Horizen deployment work

This directory tracks the Horizen-specific deployment plan without changing OpenFront's game engine or upstream server behavior.

## Intended public routes

- Game client: `https://play.horizensearch.com/openfront`
- Game backend: `https://play-servers.horizensearch.com/openfront`
- Installer: `https://admin-install.horizensearch.com`

## Current deployment boundary

OpenFront is not a static-only application. The repository's production Docker image runs a Node.js server, nginx, a master process, and game workers. It also uses HTTP APIs and WebSockets. A normal Cloudflare Worker cannot run this Docker image or host the existing Node.js cluster.

Cloudflare Workers can host the installer, static client assets, routing, and internal service bindings. Durable Objects may be useful for a future backend port, but they are not a drop-in replacement for OpenFront's current server. That would require implementing and testing the existing server protocol and worker lifecycle.

Therefore this setup deliberately does not claim that multiplayer is deployed yet. The first automated workflow builds the official client and stores the output as a GitHub Actions artifact. The next step is to validate the built output and identify the minimum server functionality required before choosing a genuinely free backend.

## Free-tier constraint

The target is $0/month. Free tiers have quotas and may sleep, throttle, or change. Do not enable paid Cloudflare Workers features, paid containers, or paid external hosting as part of this project without explicit approval.

## Build

The repository requires Node.js 24.15.x and npm 12.1.x. Follow the upstream installation instruction:

```bash
npm install --global --ignore-scripts npm@12.1.0
npm run inst
npm run build-prod
```

The Vite production build writes the client output to `static/`.

## Licensing and attribution

This fork must preserve OpenFront's AGPL-3.0 source-code obligations and the visible OpenFront contributor notices. The repository's assets have a separate CC BY-SA 4.0 license. Review `LICENSE`, `LICENSE-ASSETS`, and `LICENSING.md` before publishing a modified or hosted version. Do not remove upstream attribution or imply that Horizen owns the original game.
