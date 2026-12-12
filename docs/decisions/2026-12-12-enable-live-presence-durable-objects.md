# Enable Live-Presence Durable Objects (`RegionShardDO` + `RingPresenceDO`)

- Status: accepted
- Date: 2026-12-12
- Decided by: Paul (selected Option A on #5490 to export and bind `RegionShardDO` and `RingPresenceDO`, wire live-presence WebSocket routes, and add graceful client fallback)

## Context

Clicking **Go live** on `arcward.app` failed with HTTP `404` on
`wss://arcward.app/_/w/1-dev%3A...%3A.../shard/<rs>/<ru>/ws` (`#5490`):

1. `RegionShardDO` (`apps/collector/src/presence-do/region-shard-do.ts`) and `RingPresenceDO`
   (`apps/collector/src/presence-do/ring-presence-do.ts`) existed and were unit-tested, but were
   neither exported from `apps/collector/src/worker.ts` nor bound in `apps/collector/wrangler.jsonc`.
2. `apps/collector/src/router.ts` had no handlers for `/_/w/:ringKey/shard/:rs/:ru/ws` or
   `/_/w/:ringKey/presence/{ws,heartbeat,constellations}`.
3. Browser clients (`apps/web/src/live-presence/`) omit `authorId` on public upgrades, send `?ro=1`,
   open a WebSocket on `/presence/ws`, and expect a 44-byte binary pose wire layout matching
   `wire.ts`.
4. When WebSocket upgrades fail repeatedly (`404`/`503`/offline), the browser retried indefinitely
   instead of calming down into solo exploration.

Paul chose **Option A** over demoting the live-presence control: bind real SQLite-backed Cloudflare
Durable Objects so `/w/` live presence works end-to-end in production and previews, with calm client
degradation when unavailable.

## Decision

- Export `RegionShardDO` and `RingPresenceDO` from `apps/collector/src/worker.ts` and bind
  `REGION_SHARD_DO` and `RING_PRESENCE_DO` in both top-level (production) and `previews` blocks of
  `apps/collector/wrangler.jsonc`, with migration `tag: "v1"` using `new_sqlite_classes`.
- Keep `REGION_SHARD_DO` and `RING_PRESENCE_DO` optional on `Env` (`apps/collector/src/env.ts`) and
  return `503 { error: "live_presence_unavailable" }` whenever unbound.
- Route `/_/w/:ringKey/shard/:rs/:ru/ws` and `/_/w/:ringKey/presence/{ws,heartbeat,constellations}`
  through `apps/collector/src/presence-do/route.ts`, enforcing canonical + named `ringKey`
  validation, finite integer `(rs, ru)`, same-origin `Origin` verification (`403` on cross-origin
  WebSocket upgrades), IP rate limiting (`429`), anti-spoofing rejection of `agent:` on public human
  upgrades (`403`), and server-assigned ephemeral `guest:<uuid>` `x-arcward-author-id`.
- Add Hibernating WebSocket handling in `RingPresenceDO` matching the exact client JSON contract
  (`hello`, `heartbeat`, `ping`, `visibility`, `set_hide_agents`) and align `presence-do/codec.ts`
  44-byte pose framing with `apps/web/src/live-presence/wire.ts`.
- Cap consecutive never-opened WebSocket upgrade failures in `apps/web/src/live-presence/` (default
  3) so repeated failures stop reconnect churn and display `"Live presence unavailable — exploring
  solo"` until wakeup or ring change.

## Consequences

- Production and Worker Preview deploys instantiate zero-cost-at-rest SQLite Durable Objects per
  active ring (`RingPresenceDO`) and active `2,048 m` Level-5 shard (`RegionShardDO`), leveraging
  Cloudflare WebSocket Hibernation API.
- Clicking **Go live** on `/w/` upgrades cleanly (`101`) for both canonical `1-dev:<seed>:<salt>`
  ring keys and named `/w/<ring>` slugs.
- If the backend is offline or Durable Objects are unbound (`503`), explorers seamlessly fall back
  to solo exploration without console or reconnect spam.
