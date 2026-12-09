# 2026-12-09 — Fix `#1816` (`@arcward/worldgen` worker `setRing`/`init` error isolation & `stop()` teardown hardening)

- **Tool / Model:** `[antigravity gemini-4-neon]`
- **Issue:** `#1816`
- **Branch:** `antigravity/fix-1816-worldgen-worker-guards`

## What changed

1. **`packages/worldgen/src/worker.ts`:**
   - **`registerJobHandlers()`**: rejects empty or whitespace-only `handler.kind` strings.
   - **`setRing()`**: catches `ringContext(spec)` throws on degenerate/malformed `RingSpec` broadcasts, reporting cleanly via `postError()` while preserving the previously active valid `RingContext`; ignores calls once `stopped` is true.
   - **`handleInit()`**: validates `isPortLike(msg.jobs)` and non-negative integer `msg.index` before attaching `error`/`unhandledrejection` listeners or setting `initialised = true`; if `serveJobs()` throws, rolls back `detachErrorListeners()`, `initialised = false`, `stopJobs = null`, and `obsPort = null` (after reporting via `postError()`) so a failed init never leaks listeners or wedges the worker; ignores late calls once `stopped` is true.
   - **`stop()`**: sets `stopped = true` and isolates `stopJobs()`, `unlistenScope()`, `removeEventListener('error' / 'unhandledrejection')`, and `obsPort.close()` in independent `try/catch` blocks so a throwing/detached port never skips listener removal, LRU cache cleanup, or `obsPort` closure.
2. **`packages/worldgen/src/worker.test.ts`:**
   - Added deterministic regression test covering empty `handler.kind` rejection, malformed `init` ignoring, throwing `jobs` port init rollback + subsequent valid init recovery, malformed `setRing` error reporting while preserving the prior `RingContext`, and throwing port teardown inside `stop()`.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/worldgen typecheck`: **PASS**
- `pnpm --filter @arcward/worldgen exec biome check .`: **PASS** (`269` files, `0` issues)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/worker.test.ts`: **PASS** (`1/1` file, `3/3` tests, `46 ms`)
