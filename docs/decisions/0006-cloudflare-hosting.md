# 0006. The game is hosted on Cloudflare

- Status: accepted
- Date: 2026-12-07
- Decided by: Paul

## Context
Paul wants the project hosted on Cloudflare as well as kept on GitHub. The game is a static WebGPU client now, and later needs shared worlds.

## Decision
Cloudflare is the hosting platform. GitHub stays the source of truth for code, docs and assets.

Proposed mapping, to be confirmed when each piece is built:

| Need | Cloudflare product |
| --- | --- |
| The game client and demos (static files) | Workers static assets, deployed from this repo |
| Preview of each branch or pull request | Workers preview deployments |
| Large assets (models, textures) | R2 |
| Multiplayer region servers and saved world changes (later) | Durable Objects, one per active region, with their built-in storage |
| Accounts, world lists, share links (later) | Workers with D1 or KV |

## Consequences
- Server-side code must run in the Workers runtime, so `worldgen` and `sim` stay free of Node-only and browser-only APIs. This fits rule 4 in `../design/05-architecture.md`.
- A region with nobody in it costs nothing, which suits a world this large.
- Nothing is deployed yet. The first deployment is the step 3 scale prototype, unless Paul wants the design docs published sooner.
