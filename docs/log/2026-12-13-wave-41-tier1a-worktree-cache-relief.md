# 2026-12-13 — Wave 41 Tier 1A: Worktree Cache Relief & Collector Test State Isolation (`#5691`)

## Summary

Eliminated per-worktree `node_modules/.vitest-cache` (`~2.8 GiB` / `~96k` files per worktree under `vitest@5.1.1`) and `node_modules/.vite-vitest-*` bloat, added a deterministic bounded LRU cache pruner wired post-check in `tools/check/src/run-check.ts`, and hardened `apps/collector` test helpers with signal/exit temp-directory cleanup — with **zero** edits to `pnpm-lock.yaml`, root `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `packages/core/src/**`, or `packages/render/**`.

## Changes

1. **Host-external Vitest & Vite cache resolution (`packages/testkit`):**
   - Added `packages/testkit/src/cache-dir.ts` (`190` LOC) and `packages/testkit/src/cache-dir.test.ts` (`188` LOC), exported via `packages/testkit/src/index.ts`.
   - Resolves a validated shared host cache root outside `node_modules/` in priority order: `ARCWARD_CACHE_DIR` -> `$XDG_CACHE_HOME/arcward` -> POSIX `/tmp/arcward-cache-<uid>` (consistent across `turbo` and direct `vitest` runs, matching `browser-slots.ts`) or `<tmpdir>/arcward-cache` on Windows. Rejects relative paths, `..` traversal, control characters, and prototype-inherited env keys.
   - Disables `test.fsModuleCache` by default in linked git worktrees (`.git` pointer file), CI (`CI=true`), and when `ARCWARD_EPHEMERAL_CACHE=1` or `ARCWARD_VITEST_FS_CACHE=0`. Even when enabled in primary local checkouts or via `ARCWARD_VITEST_FS_CACHE=1`, routes `test.fsModuleCachePath` to `<cacheRoot>/vitest/<wsKey>` and Vite `cacheDir` to `<cacheRoot>/vite/<pkgKey>/<variant>` completely outside `node_modules/`.
   - Wired into both `nodeTest()` and `browserTest()` in `packages/testkit/src/browser.ts` (automatically covering all 20 `@arcward/testkit`-backed `vitest*.config.ts` configs) and updated `packages/testkit/src/index.test.ts`.
2. **Standalone `vitest.config.ts` configs (10 packages):**
   - Updated `apps/collector`, `packages/core`, `packages/capabilities`, `packages/perfkit`, `tools/bench`, `tools/check`, `tools/logs`, `tools/models`, `tools/new-package`, and `tools/trace` so every standalone Vitest config defaults `fsModuleCache: false` (opt-in via `ARCWARD_VITEST_FS_CACHE=1`, overridden by `ARCWARD_EPHEMERAL_CACHE=1`) and routes both `cacheDir` and `fsModuleCachePath` outside `node_modules/` without importing `@arcward/testkit` (preserving Layer 0 isolation for `packages/core` and `packages/perfkit`).
3. **Bounded LRU cache pruner (`tools/check`):**
   - Added `tools/check/src/cache-prune.ts` (`365` LOC) and `tools/check/src/cache-prune.test.ts` (`230` LOC).
   - Enforces deterministic LRU caps (`ARCWARD_TURBO_CACHE_MAX_MB=1024`, `ARCWARD_VITEST_CACHE_MAX_MB=512`, `ARCWARD_OBSERVABILITY_CACHE_MAX_MB=64`) with a 10-minute `mtimeMs` safety margin, symlink safety, concurrent-unlink resilience, `ARCWARD_CACHE_PRUNE_DISABLE=1` opt-out, zero-byte pruning of legacy `node_modules/.vitest-cache` / `node_modules/.vite-vitest-*`, preservation of `apps/collector/.wrangler/state/v3/d1` (`pnpm dev` / `pnpm logs`), and CLI flags `--dry-run`, `--force`, `--all`, `--max-mb`, `--turbo-max-mb`, `--vitest-max-mb`, `--observability-max-mb`, `--json`.
   - Wired best-effort post-check invocation into `tools/check/src/run-check.ts` (`652/700` LOC).
4. **Ephemeral `apps/collector` test state cleanup:**
   - Added `createTempDirRegistry()` and `registerEphemeralTempDir()` in `apps/collector/src/test/d1-template.ts` (`307` LOC), wired into `apps/collector/src/test/global-setup.ts` (`20` LOC) and `apps/collector/src/test/worker.ts` (`172` LOC), so `os.tmpdir()/arcward-collector-*` and `arcward-collector-d1-*` directories are cleaned up idempotently on normal teardown, `exit`, `SIGINT`, and `SIGTERM` without swallowing signals when Vitest holds its own handlers.
   - Added regression tests in `apps/collector/src/test/d1-template.test.ts` verifying cleanup hooks, standalone cache relocation, and zero writes to `apps/collector/.wrangler/state`.

## Verification & Measurements (Part-1 Off-GPU, Zero Chromium)

- **Targeted package checks (all PASS):**
  - `@arcward/testkit`: `typecheck` + `lint` (`18` files) + `test:node` (`7/7` files, `48/48` tests, `881 ms`)
  - `@arcward/tool-check`: `typecheck` + `lint` (`73` files) + `test:node` (`23/23` files, `179/179` tests, `6.38 s`, including live `runAll` with all `22` repo checks + `dead-code` + `max-loc` ratchets)
  - `@arcward/collector`: `typecheck` + `lint` (`175` files) + `test:node` (`61/61` files, `461/461` tests, `21.44 s`)
  - Standalone packages (`@arcward/core` `23/23`, `@arcward/capabilities` `4/4`, `@arcward/perfkit`, `@arcward/tool-logs` `11/11`, `@arcward/tool-models` `81/81`, `@arcward/tool-new-package` `1/1`, `@arcward/tool-trace` `3/3`): all `typecheck` + `lint` + `test:node` PASS.
  - `node tools/check/src/cache-prune.ts --dry-run`: PASS (`0.0 MiB`, all 4 buckets evaluated cleanly).
- **Full off-GPU affected workspace check (`TURBO_FORCE=true pnpm check --browser=none`):**
  - `repo checks`: `22/22` PASS (`3.2 s`)
  - `bundle-budget` ratchet (post-build): PASS
  - Turbo DAG: `82/83` uncached tasks across all `27` affected packages PASS (including `@arcward/web` `410/410` files / `2,409/2,409` tests, `@arcward/collector` `61/61` files / `461/461` tests, `@arcward/render`, `@arcward/worldgen`, `@arcward/sim`).
  - Only failing task: `@arcward/tool-bench#test:node` (`src/server.test.ts` — pre-existing `origin/main` regression `#5701` missing `flagManifest` plugin after `#5560`, tracked in open fix PR `#5706`). Once `#5706` lands on `main`, this branch will merge `origin/main` and re-run `TURBO_FORCE=true pnpm check --strict --browser=none` for a clean 100% pass.
- **Measured disk footprint after running all 27 affected packages (`test:node`):**
  - `node_modules/.vitest-cache` (root & all packages): **`0 B` / `0` files** (absent; down from `~2.8 GiB` / `~96,000` files per worktree)
  - `node_modules/.vite-vitest-*` (root & all packages): **`0 B` / `0` files** (absent)
  - `apps/collector/.wrangler/state`: **`0 B` / `0` files** (absent; `.wrangler/tmp` empty)
  - External shared host cache (`/tmp/arcward-cache-<uid>`): **`332 KiB`** total across all 27 packages (`0 B` in `vitest/` under default worktree `fsModuleCache: false`; opt-in `ARCWARD_VITEST_FS_CACHE=1` verified writing strictly under `<ARCWARD_CACHE_DIR>/vitest/<wsKey>` with `0` files in `node_modules/.vitest-cache`).
