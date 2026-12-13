# 2026-12-12: Design 65 Phase B.3 — Live-Presence `WebSocketDoAdapter` Migration (`Refs #5377, Refs #5374`)

- **Date:** 2026-12-12
- **Branch:** `antigravity/feat-5377-live-presence-ws-adapter` (from `origin/main` `9f7988003`)
- **Design Doc:** [`docs/design/65-client-first-layering-and-transport.md`](../design/65-client-first-layering-and-transport.md) (Sections 4.3 & 5 Phase B.3)

## Summary of Changes

1. **Replaced custom WebSocket state machine in `apps/web/src/live-presence/wire.ts` with canonical `@arcward/transport` `createWebSocketDoAdapter`:**
   - Removed the duplicate ~170-line manual WebSocket listener, UTF-8 byte counter (`UTF8_ENCODER`), JSON/binary routing, and `MAX_PENDING_FRAMES` queueing implementation from `openManagedSocket`.
   - Backed `openManagedSocket` directly with `createWebSocketDoAdapter` (`WebSocketPort` + `ReconnectBackoff` + `LinkQualityTracker`), routing JSON control frames through `adapter.control`, `44 B` binary `PosePacket` frames through `adapter.datagrams` (with bounded drop-oldest congestion backpressure and `.slice()` aliasing protection), and enforcing `64 KiB` (`MAX_WS_PAYLOAD_BYTES`) payload limits.
   - Exposed `adapter: TransportAdapter` directly on `ManagedSocket` while preserving `createSocket` test factory injection, synchronous factory error propagation, pre-open (`WS_OPEN`) `onOpen(socket)` delivery, `readOnly` datagram enforcement, optional adapter `autoReconnect`, and listener/timer cleanup on `close()`.
   - Re-exported `WS_CONNECTING` / `WS_OPEN` from `@arcward/transport` (`WS_READY_CONNECTING` / `WS_READY_OPEN`).
   - Reduced `wire.ts` line count (`676 -> 645` LOC; well within `676` ratchet cap).

2. **Unified reconnect orchestration & offline resilience in `apps/web/src/live-presence/client.ts`:**
   - Passed shard/presence `ReconnectBackoff` instances cleanly through `openManagedSocket` and updated `onOpen(sock)` handlers to avoid pre-open TDZ races.
   - Consolidated duplicated presence/shard backoff maps and timer helpers (`presenceReconnect*` + `shardReconnect*`) into shared key-indexed helpers (`getBackoff`, `clearReconnect`, `scheduleReconnect`, `handleSocketFailure`), shrinking `client.ts` from `1287 -> 1280` LOC (strictly below `1297` ratchet cap).
   - Added offline resilience: `isNavigatorOnline()` + `browserOffline` gating in `ensurePresenceSocket`, `syncRegionSockets`, and `handleWakeup()`, plus socket/timer teardown in `handleOffline()`, eliminating spurious WebSocket dials while `navigator.onLine === false` and cleanly reconnecting to the player's latest `lastKnownPos` upon online wakeup.
   - Strictly avoided any Wave 36 (`#5505`–`#5509`) telemetry hooks (`net.ws_error` / `lp:wsError`), keeping this change scoped exclusively to Design 65 Phase B.3 transport unification.

3. **Expanded unit tests in `apps/web/src/live-presence/live-presence.test.ts`:**
   - Added tests covering `WebSocketDoAdapter` backing (`kind: 'do-websocket'`, `hibernatable: true`), strict JSON control vs `44 B` binary `PosePacket` datagram separation, congestion drop-oldest backpressure, `readOnly: true` datagram blocking, deterministic `ReconnectBackoff` with fake timers + timer cancellation on `close()`, full WebSocket listener cleanup, and `navigator.onLine === false` offline resilience + online wakeup recovery.
   - Re-verified `src/live-presence/live-presence.test.ts` (`19/19` passed) and `src/live-presence/net-worker.test.ts` (`6/6` passed) alongside `@arcward/web` `lint` (`1428` files) and `typecheck` prior to full checks.

## Verification

- Local targeted checks run before full check:
  - `pnpm --filter @arcward/web lint`: passed (`1428` files, `0` errors)
  - `pnpm --filter @arcward/web typecheck`: passed (`0` errors)
  - `pnpm --filter @arcward/web exec vitest run --project node src/live-presence/live-presence.test.ts src/live-presence/net-worker.test.ts`: `2/2` files, `25/25` tests passed (`326ms`)
- Off-GPU strict check (`TURBO_FORCE=true pnpm check --strict --browser=none`) and queued Chromium strict check (`ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`) recorded on the PR.
