# 2026-12-16: Stabilize `region-notify.worker.test.ts` WebSocket lifecycle under load (#7057)

- **Task / Issue:** `#7057` (`found`, `bug`)
- **Branch:** `antigravity/fix-region-notify-ws-flake-7057`
- **Base `origin/main`:** `8689e69f1`

## Root cause

`apps/collector/src/lib/region-notify.worker.test.ts` opened raw `new WebSocket(...)` connections against the local Wrangler/workerd loopback proxy (`127.0.0.1:<port>`) without any pre-open loopback retry or per-test teardown:
1. Under concurrent `pnpm check` load, `undici`'s WebSocket client could drop or fail an initial pre-open handshake (`failWebsocketConnection` / `#onSocketClose`), immediately rejecting `listen()` without retrying (unlike HTTP `worker.fetch` which already used `fetchWithLoopbackRetry`).
2. Previously opened sockets were left open across all 5 tests in the file (including earlier test `1/0/ws` sockets staying connected into test 4 on the exact same `(1, 0)` shard) and only synchronously signalled `.close()` in `afterAll` without awaiting close completion before `worker.dispose()`.

## What changed

- `apps/collector/src/test/worker.ts`:
  - Added `isTransientWebSocketHandshakeError`, `closeWebSocketGracefully`, and `openWebSocketWithLoopbackRetry` (bounded 4-attempt pre-open retry with 150 ms linear backoff and 5,000 ms attempt timeout; closes aborted pre-open sockets and fails fast on non-transient errors).
- `apps/collector/src/lib/region-notify.worker.test.ts`:
  - Updated `listen()` to connect via `openWebSocketWithLoopbackRetry`.
  - Added `afterEach` (and updated `afterAll`) to drain `closeWebSocketGracefully()` on all sockets between tests and before `worker.dispose()`, preserving every behavioral assertion untouched.
- `apps/collector/src/test/d1-template.test.ts`:
  - Added unit test verifying pre-open transient WebSocket retry recovery, fast fail on non-transient errors, and `closeWebSocketGracefully`.

## Checks & measurements

- `pnpm --filter @arcward/collector exec vitest run src/test/d1-template.test.ts`: `1/1` test file (`11/11` tests) passed in `622ms`.
- 5 consecutive runs of `env -u CI pnpm --filter @arcward/collector exec vitest run src/lib/region-notify.worker.test.ts`: `5/5` runs passed (`25/25` test executions: `8.15s`, `7.65s`, `7.58s`, `7.48s`, `7.61s`).
- Stage-1: running `env -u CI pnpm check --strict --browser=none` (`0` Chromium).
