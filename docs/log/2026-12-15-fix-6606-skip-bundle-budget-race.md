# 2026-12-15 — Pass `skipBundleBudget` in live-repo `runAll` tests (`#6606`)

- **Issue:** `#6606` (`found,bug,size-S`)
- **Role:** `[antigravity m4-bundle]`
- **Branch:** `antigravity/fix-6606-skip-bundle-budget-race` (base `origin/main@b4c59d946`)

## Why

When a PR affects both `tools/check` and `apps/web`, Turbo Phase 2a runs `@arcward/tool-check:test:node` and `@arcward/web:build` concurrently. Both `tools/check/src/cli.test.ts` and `tools/check/src/ui-hygiene.test.ts` called `runAll(REPO_ROOT)` without `{ skipBundleBudget: true }`, which ran `checkBundleBudget(REPO_ROOT)` against `apps/web/dist/index.html` while Vite (`emptyOutDir: true`) was deleting and rewriting `apps/web/dist/assets/*`, causing spurious `apps/web/dist/index.html references missing asset` failures.

`tools/check/src/run-check.ts` already passes `--skip-bundle-budget` in Phase 1 and executes `runPostBuildBundleBudget` strictly after Phase 2a `@arcward/web:build` finishes (`#5477`).

## Changes

- **`tools/check/src/cli.test.ts`:** Passed `{ skipBundleBudget: true }` to the live-repo `runAll(REPO_ROOT, { skipBundleBudget: true })` assertion while keeping the synthetic temp-repo `runAll(tmp)` / `runAll(tmp, { skipBundleBudget: true })` bundle-budget tests intact.
- **`tools/check/src/ui-hygiene.test.ts`:** Passed `{ skipBundleBudget: true }` to `runAll(REPO_ROOT, { skipBundleBudget: true })`.
- Note: `bundle-budget` remains enforced by post-build `pnpm check` (`runPostBuildBundleBudget`), synthetic `cli.test.ts` assertions, and `ratchets.test.ts` (note: `ratchets.test.ts:429` still exercises `runRatchets(REPO_ROOT, ...)` directly per its 4-ratchet warm-snapshot CPU check).

## Verification

- `tools/check/package.json` defines no `test:browser` script (`test:node` only), so `pnpm check --strict` executes `0` Chromium/browser tests.
- Exact-head `pnpm check --strict` receipt posted on the PR.
