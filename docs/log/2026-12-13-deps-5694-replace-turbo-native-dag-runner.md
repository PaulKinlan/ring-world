# 2026-12-13 — Wave 41 Tier 2B (Staged): Zero-Dep Native Topological DAG Runner & Bounded LRU Cache (`Refs #5694`)

## Summary

Staged the complete zero-dependency native topological DAG runner and bounded `<= 1 GiB` shared host LRU receipt cache under `tools/check/src/dag/` in parallel with `#5691` and `#5692`. Per Wave 41 staging discipline, `package.json`, `pnpm-lock.yaml`, `turbo.json`, and `tools/check/src/run-check.ts` remain untouched in this draft PR so zero merge conflicts occur while `#5691`, `#5692`, and `#5693` land. Once `#5691` and `#5692` merge to `main`, the follow-up wiring commit will migrate `run-check.ts` / `pkg-run.ts` / `package.json` (`"build"`), delete `turbo` and the 9 `turbo.json` files, regenerate `pnpm-lock.yaml`, and flip to `Closes #5694`.

## Changes (`tools/check/src/dag/`)

1. **`tools/check/src/dag/graph.ts` (`466` LOC):**
   - Discovers all workspace packages (`apps/*`, `packages/*`, `tools/*`) via `readWorkspace(root)` + `package.json` `scripts`.
   - Loads task rules from `workspace-tasks.json` when present, falling back seamlessly to root `turbo.json` + per-package `<pkg>/turbo.json` overrides (honoring `$TURBO_EXTENDS$` / `$EXTENDS$` and `$TURBO_ROOT$/` / `$ROOT$/`).
   - Builds the concrete task execution graph (supporting `transit`/`^transit`, `^<task>`, intra-package deps, and explicit cross-package edges like `@arcward/web#build` -> `@arcward/collector#build` & `@arcward/collector#test:browser`), sorts deterministically with Kahn's algorithm, and rejects dependency cycles with clear error diagnostics.
   - Implements `--affected` transitive reverse-dependency expansion (plus global root inputs/assets) and `--filter=<pkg>`, `--filter=!<pkg>`, and `--filter=...[base]` selectors.
2. **`tools/check/src/dag/cache.ts` (`522` LOC):**
   - Resolves the external host DAG cache directory outside the worktree (`--cache-dir` -> `ARCWARD_DAG_CACHE_DIR` -> `ARCWARD_TURBO_CACHE_DIR` -> `<ARCWARD_CACHE_DIR>/dag` -> `<XDG_CACHE_HOME>/arcward/dag` -> POSIX `/tmp/arcward-cache-<uid>/dag` or `<tmpdir>/arcward-cache/dag` on Windows), rejecting relative paths, `..`, control chars, and prototype-inherited keys.
   - Computes deterministic SHA-256 task keys over schema version, package/task/script, Node major.minor, `pnpm-lock.yaml` hash, memoized matched input file hashes (via zero-dep `matchGlob`), declared `env` vars, upstream `transit` workspace package hashes, and upstream explicit task hashes.
   - **Never tarballs `apps/web/dist/**` or any `dist/**` directory:** writes only compact atomic JSON pass receipts (`~350 B–64 KiB` log tail). For artifact-producing tasks (`outputs`), records a lightweight local output manifest (file count, total bytes, `dist/index.html` SHA-256) and requires local verification before accepting a cache hit so fresh worktrees without `dist/` always run `vite build`.
   - Enforces a hard `<= 1 GiB` (`DEFAULT_DAG_CACHE_MAX_BYTES`) deterministic oldest-mtime-first LRU cap (`evictDagCacheLru`) with a 10-minute mtime safety margin and symlink safety.
3. **`tools/check/src/dag/runner.ts` (`457` LOC):**
   - `turbo run`-compatible CLI (`run <tasks...>`, `--affected`, `--filter=...`, `--concurrency=N`, `--continue`, `--output-logs=full|new-only|errors-only`, `--cache-dir=<dir>`, `--force`, `--base=<ref>`, honoring `ARCWARD_DAG_FORCE` and legacy `TURBO_FORCE`).
   - Bounded-concurrency topological scheduler with `<pkg>:<task>: ` line-prefixed streaming (compatible with `parseFileTimes()` in `run-check.ts` and `didWebBuildSucceed()` in `ratchets/bundle-budget.ts`), `<pkg>#<task>` failure markers, clean `SIGINT`/`SIGTERM` child teardown, and best-effort post-run LRU eviction.
4. **`tools/check/src/dag/dag.test.ts` (`505` LOC):**
   - Verifies topological ordering, cycle rejection, `--affected` / `--filter` selection, CLI parsing, glob matching, SHA-256 invalidation (source, upstream transit, declared vs undeclared env), zero `dist/**` tarballing + local output verification, bounded LRU eviction + symlink/safety-margin guards, bounded concurrency, `TURBO_FORCE` bypass, `parseFileTimes`/`didWebBuildSucceed` compatibility, and 100% parity against all 9 live `turbo.json` configs across all 29 workspace packages.

## Verification & Measurements (Part-1 Off-GPU, Zero Chromium)

- `@arcward/tool-check`: `typecheck` (`0` errors) + `lint` (`75` files clean, `32 ms`) + `test:node` (`23/23` files, `183/183` tests PASS, `src/dag/dag.test.ts` `9/9` in `243 ms`).
- `node tools/check/src/cli.ts --skip-bundle-budget`: **22/22 repo checks PASS** (including `dead-code`, `max-loc`, `layers`, `pr-quality-guards`).
- Live CLI smoke benchmark (`node tools/check/src/dag/runner.ts run lint typecheck --filter=@arcward/core --filter=@arcward/rng`):
  - Cold run: `4/4` tasks executed in **`0.82 s`** (`0` cached).
  - Warm run: `4/4` cache hits in **`0.03 s`** (`4` cached).
  - Receipt disk size: `4` compact JSON files totaling **`1.46 KiB`** (`354–376 B` each; `0` tarballs).
