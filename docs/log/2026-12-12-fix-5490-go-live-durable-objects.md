# 2026-12-12 — Fix `#5490`: Export & Bind Live-Presence Durable Objects (`RegionShardDO` + `RingPresenceDO`)

- **Tool / Agent:** Antigravity (`[antigravity live-presence]`, Go-Live Durable Objects Builder)
- **Issue:** `#5490` — Clicking **Go live** fails with `404` on `wss://arcward.app/_/w/1-dev%3A.../shard/437/-93/ws`
- **Decision:** `docs/decisions/2026-12-12-enable-live-presence-durable-objects.md` (Paul's accepted Option A)

## Root Causes Verified

1. **Unexported / Unbound Durable Objects:** `RegionShardDO` and `RingPresenceDO` existed in `apps/collector/src/presence-do/`, but were neither exported from `apps/collector/src/worker.ts` nor declared in `apps/collector/wrangler.jsonc` (`durable_objects`, `previews.durable_objects`, `migrations` with `new_sqlite_classes`).
2. **Missing Collector Routes:** `apps/collector/src/router.ts` had no handlers for `/_/w/:ringKey/shard/:rs/:ru/ws` or `/_/w/:ringKey/presence/{ws,heartbeat,constellations}`, falling through to `404`.
3. **Wire & Protocol Mismatches:**
   - Browser clients (`apps/web/src/live-presence/wire.ts`) omit `authorId` on public upgrades, pass `?ro=1` (instead of `?readOnly=1`), and open a WebSocket on `/presence/ws` (`hello`, `heartbeat`, `ping`, `visibility`, `set_hide_agents`), while `RingPresenceDO` previously served only HTTP `/heartbeat` and `/constellations`.
   - `RegionShardDO` rejected client `subscribe` (needed to promote read-only border neighbor sockets on region crossing) and `visibility` controls, and did not echo RFC 6455 close frames in `webSocketClose` (causing 10-second client close-handshake hangs in real `workerd`).
   - `apps/collector/src/presence-do/codec.ts` used a divergent byte-0 bit layout and angle scale vs `apps/web/src/live-presence/wire.ts`, which would have caused real browser 44-byte poses to fail decoding as `invalid_pose`.
4. **No Graceful Client Fallback:** When WebSocket upgrades failed repeatedly (`404`/`503`/offline), `apps/web/src/live-presence/client.ts` retried indefinitely instead of pausing churn and surfacing a calm solo status.

## What Changed

- **Cloudflare Durable Object Wiring (`apps/collector/`):**
  - Added minimal `DurableObjectId`, `DurableObjectStub`, `DurableObjectNamespace` types to `apps/collector/src/cloudflare-bindings.d.ts`, optional `REGION_SHARD_DO` & `RING_PRESENCE_DO` to `apps/collector/src/env.ts`, and kept `apps/collector/src/mcp/presence-hook.ts` compatible.
  - Exported `RegionShardDO` and `RingPresenceDO` from `apps/collector/src/worker.ts` and bound them in both top-level (production) and `previews` blocks of `apps/collector/wrangler.jsonc` with migration `v1` (`new_sqlite_classes`).
  - Hardened both DO constructors to accept native `workerd` `(state, env)` as well as test `(state, opts)` cleanly, and echoed RFC 6455 close frames in `webSocketClose` (dropping `worker.test.ts` E2E close latency from `30 s` to milliseconds).
- **Route & Protocol Parity (`apps/collector/src/presence-do/`):**
  - Added `apps/collector/src/presence-do/route.ts` (`<= 400` LOC) wired in 4 lines of `apps/collector/src/router.ts`, validating canonical `1-dev:<seed>:<salt>` and named `/w/` ring keys, finite integer `(rs, ru)`, same-origin `Origin` (`403` on CSWSH & cross-origin presence writes), IP rate limiting (`429`), anti-spoofing rejection of `agent:` / non-human `actorKind` on public upgrades and public `POST`/`DELETE /presence/heartbeat` (`403`), server-assigned ephemeral `guest:<uuid>` `x-arcward-author-id`, `?ro=1` -> `readOnly=1`, and `503 { error: 'live_presence_unavailable' }` when unbound.
  - Added Hibernating WebSocket handling in `RingPresenceDO` (`ring-presence-do.ts` + `ring-presence-ws.ts`) matching `apps/web/src/live-presence/client.ts`, added `subscribe`/`visibility` control handling to `RegionShardDO` (`region-shard-do.ts` + `shard-helpers.ts`), and aligned `presence-do/codec.ts` with `apps/web/src/live-presence/wire.ts`.
- **Client Graceful Fallback (`apps/web/src/live-presence/`):**
  - Added `apps/web/src/live-presence/fallback.ts` (`PresenceFallbackTracker`) wired into `client.ts`, `health.ts`, `boot.ts`, and `net-protocol.ts`: stops reconnect churn after consecutive never-opened upgrade failures (default 3), surfaces `"Live presence unavailable — exploring solo"` in the pill/drawer, disables Go Public while unavailable, and recovers cleanly on wakeup / online / ring switch.
- **Tests & Decision:**
  - Added `docs/decisions/2026-12-12-enable-live-presence-durable-objects.md`.
  - Added `apps/collector/src/presence-do/route.test.ts` (unit + protocol parity), real `workerd` Miniflare E2E WebSocket upgrade (`101`) + pose relay + security tests in `apps/collector/src/worker.test.ts`, and graceful fallback tests in `apps/web/src/live-presence/live-presence.test.ts`.

## Verification

- All modified and new source files remain strictly within their LOC caps (`max-loc` / `god-files-allowlist.json`), with zero dead exports.
- Verified `wrangler deploy --dry-run` (`pnpm --filter @arcward/collector build`), collector unit + `workerd` E2E tests, web live-presence tests, and full `ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict` after merging latest `origin/main`.
- **Verifier security follow-up (`PR #5513`):** Hardened public `POST`/`DELETE /_/w/:ringKey/presence/heartbeat` in `apps/collector/src/presence-do/route.ts` to enforce same-origin `Origin` (`403`), bounded JSON parsing (`415`/`413`/`400`), human-only anti-spoofing (`403` on non-human `actorKind` or `agent:` `authorId`, including HPP on `DELETE`), and allowlisted payload/query forwarding to `RING_PRESENCE_DO`, with unit and `workerd` E2E regression tests.
