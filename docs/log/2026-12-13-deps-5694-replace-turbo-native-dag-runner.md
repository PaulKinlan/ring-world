# 2026-12-13 — Wave 41 Tier 2B: Replace `turbo` with Zero-Dep Native Topological DAG Runner & Bounded 1 GiB LRU Cache (`Closes #5694`)

## Summary

Completely removed `turbo@2.11.12` and all `@turbo/*` native platform binaries (`-116` lines from `pnpm-lock.yaml`, `-35–48 MB` native binary per install, eliminating unbounded `~22 GiB` `.turbo/cache` tarballing `~234 MB` `apps/web/dist/**`), replacing all 9 `turbo.json` files with `workspace-tasks.json` and a zero-dependency native topological DAG runner under `tools/check/src/dag/`.

## Changes

1. **Zero-dep native topological DAG runner & bounded `<= 1 GiB` LRU cache (`tools/check/src/dag/`):**
   - `tools/check/src/dag/graph.ts` (`466` LOC): discovers all 29 workspace packages via `readWorkspace(root)` + `package.json` `scripts`; loads `workspace-tasks.json` (with `$ROOT$/` and `$EXTENDS$` support); builds the concrete task DAG (including `transit`/`^transit`, `^<task>`, and explicit cross-package edges such as `@arcward/web#build` -> `@arcward/collector#build` & `@arcward/collector#test:browser`); performs deterministic Kahn topological sort with cycle rejection; implements `--affected` reverse-dependency expansion and `--filter` (`@arcward/pkg`, `!@arcward/pkg`, `...[base]`).
   - `tools/check/src/dag/cache.ts` (`524` LOC): resolves a validated external host DAG cache directory (`--cache-dir` -> `ARCWARD_DAG_CACHE_DIR` -> `ARCWARD_TURBO_CACHE_DIR` -> `<ARCWARD_CACHE_DIR>/dag` -> `$XDG_CACHE_HOME/arcward/dag` -> POSIX `/tmp/arcward-cache-<uid>/dag` or `<tmpdir>/arcward-cache/dag` on Windows); computes deterministic SHA-256 task hashes over matched input files + `pnpm-lock.yaml` + Node minor + declared `env` + upstream `transit` & explicit task hashes; writes **compact JSON receipts only (never tarballs `dist/**`)**; validates local `dist/index.html` + output manifest before accepting build cache hits; enforces a hard `<= 1 GiB` symlink-safe LRU cap (`10m` mtime safety margin).
   - `tools/check/src/dag/runner.ts` (`457` LOC): bounded-concurrency topological scheduler with `<pkg>:<task>: ` streaming output (compatible with `parseFileTimes()` and `didWebBuildSucceed()`), `ARCWARD_DAG_FORCE` / `TURBO_FORCE` bypass, clean `SIGINT`/`SIGTERM` child teardown, and post-run LRU eviction.
   - `tools/check/src/dag/dag.test.ts` (`506` LOC): unit tests + live-repo parity checks across all 29 workspace packages and all 8 false-cache-hit contracts.
2. **Consolidated task manifest & `turbo` removal:**
   - Added `workspace-tasks.json` consolidating 100% of root `turbo.json` + all 8 package `turbo.json` overrides (`@arcward/{collector,web,detmath,noise,render,tool-bench,tool-models,tool-surfaces}`).
   - Deleted all 9 `turbo.json` files.
   - Updated `package.json`: removed `"turbo": "2.11.12"` from `devDependencies`, switched `"build"` to `"node tools/check/src/dag/runner.ts run build"`, and added `"clean:caches": "node tools/check/src/cache-prune.ts"`.
   - Regenerated `pnpm-lock.yaml` via `CI=true pnpm install --no-frozen-lockfile`: `-116` lines (`2,544 -> 2,428` lines), **0** `turbo` or `@turbo/*` entries remaining, all remaining Darwin/Linux optional binary pairs preserved cleanly under `enableGlobalVirtualStore: true`.
3. **Check & tooling wiring + test updates:**
   - `tools/check/src/run-check.ts` (`652/700` LOC): invokes `node tools/check/src/dag/runner.ts run ...` for Phase 2a and full Phase 2b runs; replaces `'turbo.json'` with `'workspace-tasks.json'` in `ROOT_INPUTS`.
   - `tools/check/src/pkg-run.ts`: delegates `pnpm test` / `test:node` / `test:browser` / `golden:update` to `node tools/check/src/dag/runner.ts run ...`.
   - `tools/check/src/affected-tests.ts`: supports `ARCWARD_DAG_CACHE_DIR` alongside `ARCWARD_TURBO_CACHE_DIR` and sets `cmd: 'node'` for DAG runner Phase 2b commands.
   - `tools/check/src/lockfile.ts`: removed `['@turbo/darwin-arm64', '@turbo/linux-64']` from `REQUIRED_LINUX_OPTIONAL_PAIRS`.
   - `tools/check/src/pr-quality-guards.ts`: replaced `'turbo.json'` with `'workspace-tasks.json'` in `CODE_ROOT_FILES`.
   - `tools/check/src/cache-prune.ts`: includes `<sharedCacheRoot>/dag` in the bounded 1 GiB bucket.
   - Updated `tools/check/src/infra.test.ts`, `tools/bench/src/turbo-inputs.test.ts`, and `apps/web/vitest.config.test.ts` to assert all 8 false-cache-hit contracts against `workspace-tasks.json`.

## Verification & Measurements (Part-1 Off-GPU, Zero Chromium)

- **Lockfile audit:** `grep -i turbo pnpm-lock.yaml` -> **0 matches** (`-116` lines, `2,544 -> 2,428` lines); `checkLockfile` PASS.
- **`pnpm build` (native DAG runner, zero `turbo`):**
  - Cold: `@arcward/web:build` (`1.83 s`) -> `@arcward/collector:build` (`2.0 s`), **`5.91 s`** total (`0/2` cached).
  - Warm: **`1.06 s`** total (`2/2` cached, verifying `234 MB` local `apps/web/dist` manifest without tarballing).
- **`pnpm test:node core` (`pkg-run.ts`):** `23/23` files, `160/160` tests PASS in **`0.74 s`**.
- **`pnpm clean:caches --dry-run`:** PASS (`0.0 MiB` pruned).
- **Full 28-package off-GPU check (native DAG runner, zero `turbo`):**
  - Cold (`TURBO_FORCE=true pnpm check --browser=none`): **`86/86` uncached tasks across 28 packages PASS in `125 s`** (`22/22` repo checks `2.3 s`, DAG `122.61 s`, `bundle-budget: passed`).
  - Warm (`pnpm check --browser=none`): **`86/86` tasks PASS in `7 s`** (DAG `3.96 s`, `bundle-budget: passed`).
  - **DAG cache disk footprint:** **`760 KiB`** total across all 86 tasks (`0` `.turbo/` directory created; `0` `dist/**` tarballs vs `~22 GiB` legacy `.turbo/cache`).
