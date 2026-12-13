# 2026-12-13 — Scrubbed, Rate-Limited Live-Presence WebSocket Telemetry (`Closes #5507`)

Author: `[antigravity gemini-flash-next]`

## Summary

Implemented `obs-ws-failure-telemetry` (`#5507`, Wave 36 Slice 2b) inside `apps/web/src/live-presence/` to emit scrubbed, rate-limited `net.ws_error` observability telemetry on WebSocket handshake failures and abnormal closes while staying strictly inside frozen `max-loc` caps and adding zero `@arcward/core` changes:

- **`apps/web/src/live-presence/ws-telemetry.ts`** (`144 <= 150` LOC):
  - Exported `WS_ERROR_EVENTS_PER_MIN = 20`, `WsChannelKind = 'shard' | 'presence'`, `WsFailureRecord`, `isAbnormalWsClose(code)` (`false` for `1000` and `1001`, `true` otherwise), `createWsErrorReporter`, and `dispatchWsFailure`.
  - Enforces strict `{ channel, code, wasClean, retries }` payloads (zero raw URLs, query strings, ring names, or close reasons), deduplicates paired `error` + immediate `close` events for the same reconnect attempt, suppresses `1000` / `1001`, caps emissions at `20/min` sliding window per session, and records `obs.event('net.ws_error', rec)` + `obs.count('net.ws_error', 1)`.
- **`apps/web/src/live-presence/wire.ts`** (`661 <= 676` LOC):
  - Extended `ManagedSocketHandlers` with `onClose?: (info?: { code: number; wasClean: boolean }) => void` and `onError?: (err?: Error) => void`.
  - Extracts `code` (default `1006`) and `wasClean` (default `false`) on raw socket `close` events, detaches the listener on `cleanupSubs()` (`0` leaked listeners on intentional `close()`), and forwards `{ code, wasClean }` through `onClose`.
- **`apps/web/src/live-presence/net-protocol.ts` & `apps/web/src/live-presence/net-worker-runtime.ts`** (`739 <= 740` LOC) & **`apps/web/src/live-presence/client.ts`** (`<= 1297` LOC):
  - Added `{ type: 'lp:wsError', id, channel, code, wasClean, retries }` to `NetWorkerOutMessage`.
  - Added optional `onSocketError?: (rec: WsFailureRecord) => void` on `LivePresenceClientOptions`.
  - Wired `'presence'` and `'shard'` handshake errors, abnormal closes, and constructor failures to `wsTelemetry` in `client.ts` (worker runtime forwards scrubbed failures via `lp:wsError` to the main-thread proxy's `createWsErrorReporter()`; in-process mode emits directly unless custom `onSocketError` is provided; intentional `stop()` / `closeAllSockets()` / offline teardowns emit zero errors).
- **`apps/web/src/live-presence/ws-telemetry.test.ts` & `apps/web/src/live-presence/net-worker.test.ts`**:
  - Added deterministic unit tests for `isAbnormalWsClose`, `1000`/`1001` suppression, `error` + `close` deduplication, `20/min` rate limit & 60 s recovery, default `{ code: 1006, wasClean: false }` extraction, zero secret/URL/ring leakage in `obs.event` / `obs.count`, and end-to-end `startNetWorker` -> `lp:wsError` forwarding over `MessageChannel`.

## Verification

- Initial targeted Node tests (`ws-telemetry.test.ts`, `live-presence.test.ts`, `net-worker.test.ts`): `3/3` files / `30/30` tests passed (`1.53 s`).
- Exact-head off-GPU strict check (`env -u CI pnpm check --strict --browser=none`) and Chromium follow-up check recorded on the PR.
