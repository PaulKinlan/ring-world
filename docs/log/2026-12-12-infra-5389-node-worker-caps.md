# Log: #5389 Slice 1 — Bound Vitest Node worker concurrency (#5379)

- **Issues:** `Closes #5379`, `Refs #5389` (PR A of bounded Node/check concurrency)
- **Branch:** `antigravity/infra-5389-node-worker-caps` (from `origin/main` `94ee790d5`)
- **Date:** 2026-12-12

## Problem

1. `packages/testkit` bounded browser test concurrency (`resolveBrowserParallelism`) and `tools/check/vitest.config.ts` capped `maxWorkers: 2`, while all 14 `browserTest()` Node projects, `apps/collector`, `tools/logs`, and 9 pure-Node packages defaulted to Vitest's uncapped `(cores - 1)` `forks` workers per package.
2. Under concurrent Turbo DAG execution and multi-worktree check runs, uncapped per-package Node worker pools multiplied into `worktrees x dagConcurrency x (cores - 1)` concurrent processes, triggering multi-worktree CPU/RAM/swap oversubscription, process-fork churn, and Wrangler/D1 cold-start migration lock contention (#5379).
   - On an N-core runner (for instance `N = 14`, `dagConcurrency = 3`, `N - 1 = 13` uncapped Node workers/package): peak single-worktree Node forks = `3 x 13 = 39` (up to `3 x 39 = 117` across 3 active worktrees); with bounded `DEFAULT_NODE_MAX_WORKERS = 3` (and `cap = 2` for `apps/collector` / `tools/check`): peak single-worktree Node forks drops to `<= 3 x 3 = 9` (`-77%`), and `apps/collector` drops from `13` down to `2` workers (`-85%`).

## Changes

- **`packages/testkit` (`src/node-parallelism.ts`, `src/node-parallelism.test.ts`, `src/browser.ts`, `src/browser.test.ts`, `src/browser-parallelism.ts`, `src/index.ts`):**
  - Added `DEFAULT_NODE_MAX_WORKERS = 3`, `CI_NODE_MAX_WORKERS = 2`, `NODE_WORKERS_ENV = 'ARCWARD_NODE_WORKERS'`, and `resolveNodeParallelism(options?)` clamped `[1, availableParallelism()]` with `ARCWARD_NODE_WORKERS` override and optional `cap`.
  - Added `nodeTest(options?)` (`pool: 'forks'`, bounded `maxWorkers`, `60_000 ms` timeouts, configurable `isolate`) and wired `maxWorkers` + `pool: 'forks'` (with optional `nodeMaxWorkers`) into `browserTest()`'s `node` project (`projects[0]`).
- **Workspace Vitest configs (`pool: 'forks'` retained, `0` `package.json`/`pnpm-lock.yaml`/`core`/`turbo.json` changes):**
  - Testkit pure-Node packages (`packages/address`, `packages/content`, `packages/light`): `nodeTest({ isolate: false })`.
  - Stateless math `browserTest()` packages (`packages/detmath`, `packages/rng`, `packages/noise`): `browserTest({ nodeIsolate: false })`.
  - Existing worker/tool configs (`apps/collector/vitest.config.ts` capped `<= 2` for Wrangler/D1 #5379; `tools/logs/vitest.config.ts` default `3` desktop / `2` CI; `tools/check/vitest.config.ts` default `2`).
  - Pure-Node packages without `@arcward/testkit` (`packages/capabilities`, `packages/perfkit`, `tools/models`, `tools/new-package`, `tools/trace`): self-contained `ARCWARD_NODE_WORKERS` bounded configs (`default 3` / `CI 2`), leaving `trace` CLI scripts intact. (`tools/bench/vitest.config.ts` is deferred to a 1-file follow-up once pre-existing `origin/main` visual baseline drift #5400 lands, so PR #5392 does not wait on unrelated baseline PNG refreshes.)

## Verification

- Off-GPU full check on `9bd598da7`: `TURBO_FORCE=true pnpm check --strict --browser=none` passed in `88 s` (`0` cached, `80/80` Turbo tasks: `19/19` repo checks, `@arcward/collector` `54/54` `399/399` slowest `5.6 s` with `0` timeouts, `@arcward/testkit` `6/6` `39/39`, `@arcward/tool-models` `80/80` `515/515`, `@arcward/web` `363/363` `2217/2217`, `@arcward/render` `325/325` `2361/2361`, `@arcward/sim` `102 passed | 1 skipped (103)`, `@arcward/worldgen` `152 passed | 1 skipped (153)`).
- Full Chromium + Node verification (`TURBO_FORCE=true pnpm check --strict`, after dropping `tools/bench/vitest.config.ts` & syncing `origin/main`): recorded on PR #5392 for the final HEAD commit.
