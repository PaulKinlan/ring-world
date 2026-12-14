# Fix Log — `#5736` (`apps/collector/src/admin-worker.test.ts` Hang & Timeout Under Load)

- **Date:** 2026-12-13
- **Issue:** `#5736`
- **Branch:** `antigravity/fix-5736-admin-worker-timeout`
- **Root Cause:**
  1. `apps/collector/src/admin-worker.test.ts` kept both `dev` and `prod` live `workerd` instances active across the whole file and started a third concurrent instance (`w4796`) in the `#4796` describe block.
  2. `TestWorker.fetch` (`apps/collector/src/test/worker.ts`) used default HTTP/1.1 keep-alive pooling (`undici` `300 s` timeouts) with no per-attempt `AbortSignal.timeout`, allowing stalled sockets to hang for `90 s`/`120 s` Vitest timeouts and blocking `activeWorker.dispose()` during `afterAll`.
  3. `startTestWorker()` lacked bounded timeouts on `candidate.ready` and `activeWorker.dispose()`.

## Changes

- `apps/collector/src/test/d1-template.ts`: added `isAttemptTimeoutError()`.
- `apps/collector/src/test/worker.ts`:
  - Bounded `candidate.ready` (`25_000 ms`) inside `runWithTransientRetry` and bounded `dispose()` (`10_000 ms`, `5_000 ms` on failed start) with `try/finally { cleanupRoot(); }`.
  - Updated `fetchWithLoopbackRetry()` to send `Connection: close` by default (preventing keep-alive pool pinning on `dispose()`), apply a `20_000 ms` per-attempt `AbortSignal.timeout` composed with any caller `signal`, and retry `TimeoutError` strictly for idempotent `GET`/`HEAD` requests.
- `apps/collector/src/admin-worker.test.ts`: scoped `dev` (`describe('dev')`) and `prod` (`describe('prod without Access')`) lifecycles cleanly inside their own describe blocks so at most one `workerd` instance runs at a time.
- `apps/collector/src/test/d1-template.test.ts`: added deterministic unit tests for `Connection: close`, `AbortSignal` injection, `GET` `TimeoutError` retry, and `POST` no-timeout-retry.
