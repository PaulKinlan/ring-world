# Fix Log — `#5726` (`apps/collector` Loopback `ETIMEDOUT` on First `TestWorker.fetch`)

- **Date:** 2026-12-13
- **Issue:** `#5726`
- **Branch:** `antigravity/fix-5726-mcp-v3-startup-timeout`
- **Root Cause:** `startTestWorker()` (`apps/collector/src/test/worker.ts`) resolved immediately after `unstable_startWorker().ready` + `worker.url` without verifying the loopback TCP listener accepted connections, and `TestWorker.fetch` issued bare `fetch()` without pre-connection retry when high parallel CPU contention stalled loopback TCP `connect()` (`ETIMEDOUT` / `ECONNREFUSED`).

## Changes

- `apps/collector/src/test/d1-template.ts`:
  - Added optional `shouldRetry` predicate to `RetryOptions` in `runWithTransientRetry()`.
  - Exported `isTransientLoopbackConnectError()` matching only pre-connection socket failures (`ETIMEDOUT` / `ECONNREFUSED`) along the `cause` chain (excluding mid-response `ECONNRESET` so non-idempotent POST requests are never replayed after execution).
- `apps/collector/src/test/worker.ts`:
  - Added `waitForLoopbackTcp(base)` immediately after `worker.url` inside `startTestWorker()` using a non-destructive TCP `connect` probe with transient retry.
  - Wrapped `TestWorker.fetch` with `fetchWithLoopbackRetry()` (skipping retry when `body instanceof ReadableStream`).
- `apps/collector/src/test/d1-template.test.ts`:
  - Added deterministic unit tests covering `isTransientLoopbackConnectError`, `fetchWithLoopbackRetry` (`ETIMEDOUT` retry, `ECONNRESET` fast-fail, `ReadableStream` pass-through), and `waitForLoopbackTcp`.
