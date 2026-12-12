# Fix: Collector `workerd` Contention & Rule 9 Timeouts Under Workspace Load (#5475)

- **Date:** 2026-12-12
- **Issue:** `#5475`
- **Branch:** `antigravity/fix-5475-collector-workerd-load`

## Root Cause Investigation

Inspected `apps/collector/vitest.config.ts`, `apps/collector/src/test/{worker,d1-template,global-setup}.ts`, `apps/collector/src/{worker,admin-worker}.test.ts`, `apps/collector/src/routes/health.test.ts`, and `apps/collector/src/ring-repairs/ring-repairs.test.ts`. All five failures reported on `#5475` shared the same contention mechanism under full-workspace `pnpm check` load:

1. **Concurrent `workerd` + Wrangler esbuild amplification:** `vitest.config.ts` ran `DEFAULT_COLLECTOR_WORKERS = 2` forks, and `admin-worker.test.ts:13` simultaneously called `Promise.all([startTestWorker(), startTestWorker({ ENV: 'prod' })])` — spawning 3–4 concurrent `wrangler` esbuild + `workerd` processes inside `@arcward/collector` alone on top of 28 other workspace packages.
2. **Empirically slower even unloaded:** Measuring the full 57-file `@arcward/collector` suite on Apple Silicon:
   - `maxWorkers: 2` (baseline `main`): **31.58 s** total (`worker.test.ts` `13,425 ms`, `shared-directory.test.ts` `7,186 ms`, `admin-worker.test.ts` `6,054 ms`, `rate-limit.worker.test.ts` `3,187 ms`, `ring-repairs.worker.test.ts` `2,752 ms`).
   - `maxWorkers: 1`: **28.56 s** total (**-3.0 s / -9.6% faster overall**), cutting individual `workerd` file durations by **1.4×–12×** (`worker.test.ts` `8,099 ms`, `shared-directory.test.ts` `592 ms`, `admin-worker.test.ts` `1,894 ms`, `rate-limit.worker.test.ts` `1,222 ms`, `ring-repairs.worker.test.ts` `835 ms`) while halving peak `workerd` memory on 7.8 GiB shared VMs.
3. **Unprotected startup & tight timeouts:** `unstable_startWorker` + `worker.ready` lacked transient socket retry and in-process startup serialization, `vitest.config.ts` used tight `30 s` test / `60 s` hook deadlines (below Rule 9 10× headroom for live `workerd` + cold D1 migration under load), `d1-template.ts` used a `45 s` lock/wait timeout, and `ring-repairs.test.ts:511` used OS-timer `setTimeout(r, 0)` across 24+ concurrent DB yields under CPU starvation.

## Changes

- **`apps/collector/vitest.config.ts`:** Set `DEFAULT_COLLECTOR_WORKERS = 1` (exported `collectorMaxWorkers`), and raised `testTimeout` to `90_000 ms` and `hookTimeout` to `120_000 ms` per AGENTS.md Rule 9.
- **`apps/collector/src/test/d1-template.ts`:** Added `createAsyncSerializer()` FIFO mutex and aligned default `waitTimeoutMs` / `staleLockMs` to `90_000 ms`.
- **`apps/collector/src/test/worker.ts`:** Serialized `unstable_startWorker` + `worker.ready` through `createAsyncSerializer()` and wrapped startup in `runWithTransientRetry` (disposing partial workers on retry).
- **`apps/collector/src/admin-worker.test.ts`:** Started `dev` and `prod` test workers sequentially in `beforeAll` instead of `Promise.all`.
- **`apps/collector/src/ring-repairs/ring-repairs.test.ts`:** Replaced `setTimeout(r, 0)` in `yieldTick()` with `queueMicrotask(r)` for deterministic microtask interleaving without OS timer-queue lag.
- **`apps/collector/src/test/d1-template.test.ts`:** Added unit tests for `createAsyncSerializer` (strict mutual exclusion + failure recovery) and `collectorMaxWorkers` (`1`-worker cap regardless of `ARCWARD_NODE_WORKERS`).

## Checks

- Measured full `@arcward/collector` suite after changes + `CI=true pnpm install --frozen-lockfile && CI=true pnpm check` on latest commit (recorded on PR).
