# Log: #5357 — Apply Rule 9 10x timeout guards and bounded workers to `@arcward/tool-bench` Node tests

- **Tool / Model:** Antigravity (Gemini)
- **Issue:** Closes #5357 (also completes the deferred `tools/bench/vitest.config.ts` follow-up noted in `docs/log/2026-12-12-infra-5389-node-worker-caps.md`)
- **Branch:** `antigravity/fix-5357-bench-node-timeouts` (from `origin/main` `f8177d617`)
- **Date:** 2026-12-12

## Problem

Under heavy shared-VM concurrency (load average 83 on a 2 vCPU runner), `@arcward/tool-bench:test:node` hit four `TestTimeoutError` failures with zero assertion failures:

- `tools/bench/src/discover.test.ts`: cold-importing `bench-reference-views.ts` (Playwright/Vite + scene scan) hit Vitest's 5 s default timeout (`5013 ms`).
- `tools/bench/src/models.test.ts`: `/assets/models/` HTTP rejection + SPA fallback (`7062 ms`) and temp-fixture `startBenchServer` boot/teardown (`15847 ms`) hit Vitest's 5 s default timeout.
- `tools/bench/src/server.test.ts`: `startPrebundledBenchServer` one-shot Vite/Rolldown production build of `runner.html` hit its hardcoded 30 s timeout (`31993 ms`).

Additionally, `tools/bench` had no `vitest.config.ts`, so Vitest defaulted to uncapped `(cores - 1)` `forks` workers and 5 s / 10 s test/hook timeouts, amplifying CPU and disk contention when multiple Vite dev servers and esbuild/Rolldown builds ran in parallel.

## Changes

- **`tools/bench/vitest.config.ts`** (new):
  - Caps Vitest `forks` worker parallelism via `resolveMaxWorkers()` (`ARCWARD_NODE_WORKERS` override, `2` in CI, `3` desktop, clamped to `[1, availableParallelism()]`), matching sibling tool configs (`tools/logs`, `tools/models`).
  - Sets Rule 9 10x timeout floors (`testTimeout: 30_000`, `hookTimeout: 30_000`) for `<= 3_000 ms` bench Node tests and Vite dev-server hooks without restricting `include` (so `src/`, `gpu-checks/`, and `visual/visual.test.ts` all continue to run with per-test overrides taking precedence).
- **`tools/bench/src/discover.test.ts`**:
  - Adds Rule 9 budget comment (`BENCH_REF_VIEWS_LOAD_BUDGET_MS = 3_000`), 10x timeout guard (`30_000 ms`), and `Date.now()` elapsed timing log for `loadGpuCheckSpec('bench-reference-views')`.
- **`tools/bench/src/models.test.ts`**:
  - Adds Rule 9 budget comments, 10x timeout guards (`30_000 ms` lifecycle/HTTP, `40_000 ms` temp-fixture Vite boot+teardown), and `Date.now()` timing logs on `beforeAll` (`startBenchServer`), HTTP rejection + SPA fallback, and temp-server teardown tests.
- **`tools/bench/src/server.test.ts`**:
  - Adds Rule 9 budget comments, 10x timeout guards (`30_000 ms` lifecycle/HTTP, `100_000 ms` for `startPrebundledBenchServer` 10 s production bundle budget replacing the hardcoded `30_000 ms`), and `Date.now()` timing logs.

## Measurements (`CI=true pnpm --filter @arcward/tool-bench run test:node`, 12 files / 67 tests in 3.54 s)

- `startBenchServer(REPO_ROOT)` (`server.test.ts` `beforeAll`): `22 ms` (budget `3000 ms`, 10x guard `30000 ms`)
- `startBenchServer(REPO_ROOT)` (`models.test.ts` `beforeAll`): `26 ms` (budget `3000 ms`, 10x guard `30000 ms`)
- `models.test.ts` HTTP rejection + SPA fallback: `259 ms` (budget `3000 ms`, 10x guard `30000 ms`)
- `models.test.ts` temp `startBenchServer` + teardown: `291 ms` (budget `4000 ms`, 10x guard `40000 ms`)
- `server.test.ts` HTTP surface rejection + SPA fallback: `314 ms` (budget `3000 ms`, 10x guard `30000 ms`)
- `discover.test.ts` `loadGpuCheckSpec('bench-reference-views')`: `753 ms` (budget `3000 ms`, 10x guard `30000 ms`)
- `server.test.ts` `startPrebundledBenchServer` + checks: `2257 ms` (bundle `2250 ms`, budget `10000 ms`, 10x guard `100000 ms`)

## Verification

- `pnpm --filter @arcward/tool-bench run lint` (`biome check .` — 83 files, 0 issues)
- `pnpm --filter @arcward/tool-bench run typecheck` (`tsc --noEmit` — 0 errors)
- `CI=true pnpm --filter @arcward/tool-bench run test:node` (12/12 files, 67/67 tests passed in 3.54 s)
- Full `CI=true pnpm install --frozen-lockfile && CI=true pnpm check` recorded on the pull request for the final head commit.
