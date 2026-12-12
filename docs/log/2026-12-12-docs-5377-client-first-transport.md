# Session log — #5377 Slice 1: Client-first layering, bare `/` server-offload audit, and `TransportAdapter` architecture

**Date:** 2026-12-12
**Issue:** `#5377` (`Refs #5374`)
**PR:** `#5381`
**Agent:** Antigravity Gemini (`render-sky`)
**Branch:** `antigravity/docs-5377-client-first-transport`

## Scope & Files Changed

Docs-only Slice 1 (`0` code changes, `0` changes to `docs/design/README.md` to avoid colliding with `#5374` Phase 1 `64-perf-dashboard-and-hill-climbing.md`):

- `docs/reviews/2026-12-12-server-offload-and-offline-audit.md` — end-to-end audit of every network call, Service Worker rule, OPFS/IDB cache, and `apps/collector` route/binding on `origin/main` (`94ee790d5`), documenting 7 verified client-first / offline / DO-wiring gaps and a prioritized offload roadmap.
- `docs/design/65-client-first-layering-and-transport.md` — 3-layer client-first architecture (`Layer 0` pure client/offline core, `Layer 1` thin edge persistence, `Layer 2` pluggable `TransportAdapter`), grounded in 2026 Cloudflare `workerd` WebTransport constraints vs DO WebSocket Hibernation (`32,768` sockets/DO, `acceptWebSocket` + `serializeAttachment` + `setAlarm`) vs WebRTC DataChannels (`{ ordered: false, maxRetransmits: 0 }`) + Cloudflare Realtime TURN/SFU, complete with TypeScript contracts over `@arcward/transport` and a 3-phase implementation plan.
- `docs/log/2026-12-12-docs-5377-client-first-transport.md` — this log.

## Key Audit Facts Verified Directly

1. Solo worldgen, sim, render, audio, pressure monitoring, and `66` registered local stores (`53` exported in `apps/web/src/save-registry/stores.ts`) already execute purely client-side with strict `/r/` silence for shared-world endpoints.
2. Offline reload blocker: `apps/web/src/sw.ts:233-235` classifies `request.mode === 'navigate' || request.destination === 'document'` as `'bypass'` with no precached app shell or icon/manifest fallback, and 8 UI surfaces call `location.assign` instead of SPA `app.setRing` + `history.pushState`.
3. Worker OPFS & cache alignment: `apps/web/src/workers/opfs-tile-cache.ts` (`FileSystemSyncAccessHandle`) is tested but unwired in runtime workers, and `offline-cache` (`32 MiB`) vs `sw.ts` (`160 MiB`) share `arcward-immutable-v1` with mismatched budgets against `50M` models + `84M` surfaces.
4. DO presence status: `RingPresenceDO` and `RegionShardDO` exist in `apps/collector/src/presence-do/`, but `apps/collector/wrangler.jsonc` has no `durable_objects` bindings/migrations, `router.ts` returns `404` on `/presence/ws` and `/shard/:rs/:ru/ws`, `RingPresenceDO.fetch` lacks `/presence/ws`, and `live-presence/wire.ts` duplicates `@arcward/transport` `WebSocketPort`.

## Verification

- Final `pnpm install --frozen-lockfile && TURBO_FORCE=true pnpm check --strict` result on the ready commit is recorded on PR `#5381`.
