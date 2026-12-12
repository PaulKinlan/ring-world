---
id: obs-ws-failure-telemetry
title: "Emit scrubbed, rate-limited net.ws_error telemetry on live-presence WebSocket failures and abnormal closes"
milestone: M4
wave: 36
package: apps/web
owns:
  - apps/web/src/live-presence/ws-telemetry.ts
  - apps/web/src/live-presence/ws-telemetry.test.ts
  - apps/web/src/live-presence/wire.ts
  - apps/web/src/live-presence/net-protocol.ts
  - apps/web/src/live-presence/net-worker-runtime.ts
  - apps/web/src/live-presence/client.ts
  - apps/web/src/live-presence/net-worker.test.ts
depends_on: []
critical_path: false
size: S
design: [08-performance-and-observability.md, 32-telemetry-privacy.md, 37-mcp-webmcp-and-shared-worlds.md]
---

## Goal

Surface live-presence WebSocket handshake failures (such as the 404 regression tracked in `#5490`) and abnormal closures (`code !== 1000 && code !== 1001`) via structured `@arcward/obs` telemetry (`net.ws_error` events and counts) with route-template channel identifiers only, strict rate limiting, and zero secret/query leakage (tracked in `#5507`, decision `docs/decisions/2026-12-12-observability-hardening-no-console-patch.md`).

> **Hold & sequencing note:** Held per Paul's instruction (2026-12-12) pending go-ahead before claiming or dispatching. **Depends on `#5490`** (bug issue for Go Live Durable Object WebSocket routing; `#5490` is a bug issue rather than a `docs/tasks/` file so it is tracked here rather than in YAML `depends_on`). Note that `apps/web/src/workers/net.ts` is an 8-line entrypoint delegating to `apps/web/src/live-presence/net-worker-runtime.ts`, and `net` worker currently has no direct `@arcward/obs` `MessagePort`, so worker-hosted failures forward over `NetWorkerOutMessage` to the main-thread `obs` Hub with zero `@arcward/core` `ThreadId` changes.

## Consumes

- `packages/obs/src/recorder.ts` (`obs.event`, `obs.count` from `@arcward/obs`)
- `apps/web/src/live-presence/wire.ts` (`openManagedSocket`, `ManagedSocketHandlers` — frozen `max-loc` cap `676` LOC)
- `apps/web/src/live-presence/net-protocol.ts` (`NetWorkerOutMessage` union)
- `apps/web/src/live-presence/net-worker-runtime.ts` (`startNetWorker`, `lp:init` wiring — frozen `max-loc` cap `740` LOC)
- `apps/web/src/live-presence/client.ts` (`createLivePresenceClient`, `ensurePresenceSocket`, `syncRegionSockets`, reconnect backoff attempt counters — frozen `max-loc` cap `1297` LOC)

## Produces

- `apps/web/src/live-presence/ws-telemetry.ts` (`<= 150` LOC):
  - `WS_ERROR_EVENTS_PER_MIN = 20`
  - `WsChannelKind = 'shard' | 'presence'`
  - `WsFailureRecord`: `{ readonly channel: WsChannelKind; readonly code: number; readonly wasClean: boolean; readonly retries: number }`
  - `isAbnormalWsClose(code: number): boolean` — returns `false` for normal close (`1000`) and going-away (`1001`), `true` otherwise (including `1006` abnormal/handshake failure or `0` synthetic error).
  - `createWsErrorReporter(opts?: { nowMs?: () => number; emit?: (rec: WsFailureRecord) => void }): { reportClose(channel: WsChannelKind, code: number, wasClean: boolean, retries: number): boolean; reportError(channel: WsChannelKind, retries: number): boolean; reset(): void }`:
    - Suppresses normal closures (`code === 1000 || code === 1001`).
    - Deduplicates paired `error` + immediate `close` events for the same failure attempt so a single failed handshake does not double-emit.
    - Sanitizes numeric fields (`code` finite non-negative integer, `retries` finite non-negative integer, `wasClean` boolean) and emits **only** `{ channel, code, wasClean, retries }` (zero URLs, ring names, query tokens, or raw close `reason` free text).
    - Enforces `<= 20/min` rate cap per session; default emitter calls `obs.event('net.ws_error', rec)` + `obs.count('net.ws_error', 1)`.
- `apps/web/src/live-presence/wire.ts` (must remain `<= 676` LOC frozen cap):
  - Extends `ManagedSocketHandlers`: `onClose?: (info?: { code: number; wasClean: boolean }) => void` and `onError?: () => void`.
  - Extracts numeric `code` (default `1006`) and boolean `wasClean` (default `false`) from the `close` event object and forwards them to `safeHandlers.onClose`, and invokes `safeHandlers.onError?.()` in `onError`.
- `apps/web/src/live-presence/net-protocol.ts`:
  - Adds `{ readonly type: 'lp:wsError'; readonly id: number; readonly channel: 'shard' | 'presence'; readonly code: number; readonly wasClean: boolean; readonly retries: number }` to `NetWorkerOutMessage`.
- `apps/web/src/live-presence/client.ts` (must remain `<= 1297` LOC frozen cap) & `apps/web/src/live-presence/net-worker-runtime.ts` (must remain `<= 740` LOC frozen cap):
  - In `LivePresenceClientOptions`, adds optional `onSocketError?: (rec: WsFailureRecord) => void`.
  - When `client.ts` runs inside the `net` worker (`net-worker-runtime.ts`), `onSocketError` posts `{ type: 'lp:wsError', id: msg.id, ...rec }` back to the main-thread proxy, which feeds it to `createWsErrorReporter()`.
  - When `client.ts` runs in-process on the main thread (fallback/test mode), `client.ts` calls `onSocketError` if supplied or emits via `createWsErrorReporter()` directly.
  - Explicit local `stop()` / teardown closes are excluded so intentional disconnects never log errors.
- `apps/web/src/live-presence/ws-telemetry.test.ts` & `apps/web/src/live-presence/net-worker.test.ts`:
  - Deterministic unit tests covering handshake failures, abnormal closes (`1006`, `1011`), normal close suppression (`1000`, `1001`), error+close deduplication, `20/min` rate cap, zero URL/secret leakage, and end-to-end worker `lp:wsError` forwarding.

## Steps

1. Wait until `#5490` has merged into `main`, then merge `origin/main` and inspect `wire.ts`, `client.ts`, `net-protocol.ts`, and `net-worker-runtime.ts` for any updated line counts against `tools/check/src/ratchets/god-files-allowlist.json`.
2. Write unit tests first in `apps/web/src/live-presence/ws-telemetry.test.ts` and extend `apps/web/src/live-presence/net-worker.test.ts` covering:
   - `code: 1006, wasClean: false` on `'shard'` and `'presence'` emits `net.ws_error` event + count with `{ channel, code, wasClean, retries }`.
   - `code: 1000` and `code: 1001` closures emit nothing.
   - `error` followed immediately by `close` on the same reconnect attempt emits once (no double count).
   - Rapid reconnect storm (>20 failures/minute) caps emitted events at `20/min`.
   - Emitted payload contains strictly `{ channel, code, wasClean, retries }` — no raw URL, query params, ring name, or close reason string.
   - `startNetWorker` over `MessageChannel` forwards shard/presence WS failure events as `lp:wsError` to the main-thread host.
3. Implement `apps/web/src/live-presence/ws-telemetry.ts` (`<= 150` LOC).
4. Wire `wire.ts`, `net-protocol.ts`, `net-worker-runtime.ts`, and `client.ts` cleanly while keeping `wire.ts` (`<= 676` LOC), `net-worker-runtime.ts` (`<= 740` LOC), and `client.ts` (`<= 1297` LOC) strictly within their frozen `max-loc` caps.
5. Run `pnpm --filter @arcward/web test:node` and `TURBO_FORCE=true pnpm check --strict`.

## Definition of done

- Both `'shard'` and `'presence'` WebSocket handshake errors and abnormal closures (`code !== 1000 && code !== 1001`) emit scrubbed, rate-limited (`<= 20/min`) `obs.event('net.ws_error', { channel, code, wasClean, retries })` and `obs.count('net.ws_error', 1)` in both worker and in-process modes.
- Normal closures (`1000`, `1001`) and intentional `client.stop()` teardowns emit zero error events.
- Zero URLs, query parameters, ring names, or secret tokens appear in emitted records.
- Zero changes to `@arcward/core`; all touched files respect `max-loc` ratchet caps.
- `apps/web/src/live-presence/ws-telemetry.test.ts`, `apps/web/src/live-presence/net-worker.test.ts`, and `pnpm check --strict` pass; work logged in `docs/log/YYYY-MM-DD-obs-ws-failure-telemetry.md`.

## Out of scope

- Fixing the Durable Object WebSocket route/binding bug itself (`#5490`).
- Adding a new `'net'` `ThreadId` or changing `@arcward/core` contracts.
- Capturing HTTP `>= 400` or DOM resource load errors (`obs-native-resource-http-hooks`, `#5506`).
