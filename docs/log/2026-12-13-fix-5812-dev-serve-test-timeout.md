# 2026-12-13 — Fix `#5812`: bound & retry transient loopback `ETIMEDOUT` in `apps/web/dev/serve.test.ts`

## Summary

Hardened loopback HTTP fetches in `apps/web/dev/serve.test.ts` against transient `127.0.0.1` socket failures (`ETIMEDOUT`, `ECONNRESET`, `ECONNREFUSED`, `EPIPE`, `UND_ERR_SOCKET`, `UND_ERR_CONNECT_TIMEOUT`, `TimeoutError`) under concurrent workspace test load.

## Changes

- **`apps/web/dev/serve.test.ts`**:
  - Added `isTransientLoopbackError()` (cycle-guarded `.cause` chain walk + `TimeoutError`/code check) and `fetchLoopback()`:
    - Injects `connection: close` when not already set by caller so `undici` does not stall/recycle half-closed keep-alive sockets under heavy parallel load.
    - Applies an explicit per-attempt `AbortSignal.timeout(15_000)` budget (composed with any caller `signal` via `AbortSignal.any`).
    - Retries up to `4` attempts with short backoff (`50 * attempt` ms) strictly for idempotent `GET`/`HEAD` requests without `ReadableStream` bodies.
  - Routed all loopback requests in `serve.test.ts` (`get()`, workbench module fetches, `/assets/surfaces/*` `GET`/`HEAD`) through `fetchLoopback()`.
  - Added deterministic unit tests (`describe('fetchLoopback (#5812)')`) covering `ETIMEDOUT`/`ECONNRESET`/`TimeoutError` retries, `connection: close` + signal injection, and fail-fast on `POST`, `404`, and caller aborts.

## Verification

- `pnpm --filter @arcward/web exec vitest run --project node dev/serve.test.ts` and `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` run against committed branch; full strict receipt recorded on the PR.
