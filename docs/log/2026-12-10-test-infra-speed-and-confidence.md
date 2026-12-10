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

- Pending final post-edit benchmark numbers & full `pnpm check` run.
