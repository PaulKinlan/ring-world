# 2026-12-10 — Test Infrastructure Speed & Pre-Merge Confidence Gate

- **Agent:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
- **Branch:** `antigravity/feat-test-infra-speed-and-confidence`
- **Scope:** Root `turbo.json`, package `turbo.json` files (`apps/{web,collector}`, `tools/{models,bench,surfaces}`, `packages/{detmath,noise}`), root & workspace `package.json` scripts (`test:node`, `test:browser`, `build`, `hooks:install`, `pr:merge`), `tools/check/**`, `.githooks/pre-push`

## What changed

1. **Closed all 8 `turbo.json` false-cache-hit holes:**
   - Added `assets/models/**` to root `globalDependencies` alongside `assets/surfaces/**`.
   - Added `ARCWARD_BROWSER_WS_ENDPOINT` to root `globalPassThroughEnv`.
   - Added dedicated `turbo.json` configs for `tools/models` (`generate/**`), `tools/bench` (`visual/**`, `gpu-checks/**`, `scenes/**`), `packages/detmath` (`wasm/**`, `test-support/**`), and `packages/noise` (`wasm/**`).
   - Updated `apps/collector/turbo.json` (`scripts/**`, `wrangler.preview-migrations.jsonc`, `build` depending on `@arcward/web#build`), `apps/web/turbo.json` (`public/**`, `bench/**`, `dev/**`), and `tools/surfaces/turbo.json` (`test:node`).
   - Added `assets/models/`, `assets/surfaces/`, and `.githooks/` to `ROOT_INPUT_PREFIXES` in `tools/check/src/run-check.ts`.
2. **Split `test:node`, `test:browser`, and `build` as independent Turbo tasks:**
   - Added `test:node` across all 27 workspace packages (keeping `test` 100% backwards-compatible), and `test:browser` across all 14 `browserTest()` packages plus `tools/bench` (`visual/visual.test.ts`, excluded from `tools/bench` `test:node`).
   - Added `tools/check/src/collector-build.ts` (`wrangler deploy --dry-run` with isolated temp `HOME`/`XDG_CONFIG_HOME`/`--outdir`) wired as `@arcward/collector`'s `build` script alongside `@arcward/web`'s `vite build`.
3. **Eliminated O(N²) scanner & regex bottlenecks + shared `RepoSnapshot` in `tools/check`:**
   - Added `tools/check/src/snapshot.ts` (`withRepoSnapshot`) sharing one sorted workspace `.ts` walk, file text cache, and `stripNonCode` cache across all 17 checks in `runAll(root)`.
   - Replaced O(N²) full-prefix scans in `determinism.ts` (`regexMayStart`) and `imports.ts` (`isImportSpecifierContext`) with O(1) backward scanners, bulk-sliced plain spans in `stripNonCode` / `stripNonImportCode`, and fixed catastrophic `^\s*` multiline backtracking in `IMPORT_RE` (`^[ \t]*` + `[^;'"=():]*?`).
4. **Upgraded `tools/check/src/run-check.ts` + Local Pre-Push / Merge Confidence Gate:**
   - Overlapped single-DAG Turbo execution (`typecheck`, `lint`, `test:node`, `build`, plus `test:browser` strictly for changed browser packages) with live streaming stdout/stderr and optional shared Playwright `launchServer` (`ARCWARD_BROWSER_WS_ENDPOINT`, gracefully ignored if unavailable).
   - Added `--strict` mode (`origin/main` ancestry + clean tree enforcement) and SHA-bound `.git/arcward-check-receipt.json` (`tools/check/src/receipt.ts`, worktree-safe via `git rev-parse --git-dir`).
   - Added `.githooks/pre-push`, `tools/check/src/verify-receipt.ts`, `tools/check/src/hooks-install.ts` (`pnpm hooks:install`), and `tools/check/src/merge-pr.ts` (`pnpm pr:merge <pr>`).

## Measurements

- **`node tools/check/src/cli.ts` (`runAll` — 17 repo checks):**
  - Before (`origin/main`): `30,969 ms` under concurrent load (`imports` alone `16,900 ms` = 55%; unloaded baseline `user 3.59 s` / `5,485 ms` `runAll` with `imports` `2,648 ms` = 48%).
  - After (`RepoSnapshot` + O(1) `regexMayStart`/`isImportSpecifierContext` + zero-rope-flattening `parts.push` + horizontal-whitespace `IMPORT_RE` + keyword pre-filters): **`3.31 s` `runAll` (`9.37×` faster under load)**, **`user 2.30 s` (`-36%` CPU)**, `determinism` `691 ms -> 18 ms`, `no-innerhtml` `704 ms -> 47 ms`, `perf-now` `1,867 ms -> 78 ms`, `ui-hygiene` `1,909 ms -> 271 ms`.
- **`@arcward/tool-check` Vitest (`testTimeout: 60_000`, `maxWorkers: 2`, `isolate: false`):** `11/11` files, **`80/80` tests PASS** (including new `infra.test.ts` `8/8` tests; eliminates prior `ui-hygiene.test.ts` 30s timeout).
- **Turbo `build` (`@arcward/web` `vite build` + `@arcward/collector` `wrangler deploy --dry-run`):**
  - Cold: `2/2` PASS (`@arcward/web:build` `2,195` modules + `@arcward/collector:build` `wrangler deploy --dry-run` against `apps/web/dist`).
  - Warm: **`2/2 FULL TURBO` in `1.52 s`**.
- **Split `test:browser` spot-check (`@arcward/testkit` + `@arcward/transport` incl. `vitest.copy.config.ts`):** `2/2` tasks PASS (`1/1` isolated + `4/4` isolated + `4/4` copy = `52/52` browser tests in **`8.09 s`**).
- **Full overlapped `pnpm check --strict --browser=none` (`repo checks` + `27/27 typecheck` + `27/27 lint` + `27/27 test:node` + `2/2 build`):** **`83/83` Turbo tasks PASS** (incl. `@arcward/web` `238/238` files `1,394/1,394` tests, `@arcward/render` `285/285` files `1,982/1,982` tests, `@arcward/collector` `34/34` `278/278`, `@arcward/tool-check` `11/11` `80/80`).
- **SHA-bound check receipt & pre-push verification (`node tools/check/src/verify-receipt.ts`):** verified live block when `origin/main` advances ahead of `HEAD`, and verified clean pass after merging `origin/main` and running `pnpm check --strict`.
