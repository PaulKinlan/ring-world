# Log: #5477 — Defer `bundle-budget` ratchet in `pnpm check` until after Phase 2a `@arcward/web:build`

- **Tool / Model:** Antigravity (Gemini)
- **Issue:** Closes #5477
- **Branch:** `antigravity/fix-5477-bundle-budget-order` (from `origin/main` `a790059a2`)
- **Date:** 2026-12-12

## Problem

`tools/check/src/run-check.ts` ran `tools/check/src/cli.ts` (`runRatchets` -> `checkBundleBudget`) in Phase 1 **before** Phase 2a rebuilt `@arcward/web`. In persistent worktrees with a pre-existing `apps/web/dist/` from an earlier branch, Phase 1 failed on stale `dist/` artifacts before `@arcward/web:build` could regenerate them, and PRs touching `apps/web` evaluated the previous build instead of the commit under test.

## Changes

- **`tools/check/src/ratchets/index.ts`**:
  - Added `skipBundleBudget?: boolean` to `RatchetOptions` so `runRatchets` can defer `checkBundleBudget` without disabling the other static ratchets (`default-flags-ceiling`, `max-loc`, `dead-code`).
- **`tools/check/src/ratchets/bundle-budget.ts`**:
  - Added `didWebBuildSucceed(turboOutput)` (ANSI-safe check for `@arcward/web:build:` without `@arcward/web#build` failure) and `runPostBuildBundleBudget(root, turboOutput, noBuild, options?)`, which evaluates `checkBundleBudget(root, { requireDist: true })` strictly after `@arcward/web:build` has produced fresh `apps/web/dist/` output.
- **`tools/check/src/cli.ts`**:
  - Added optional `{ skipBundleBudget?: boolean }` parameter to `runAll()` and `--skip-bundle-budget` CLI flag. Standalone `node tools/check/src/cli.ts` and `runAll(root)` remain backwards-compatible and still run all 4 ratchets.
- **`tools/check/src/run-check.ts`**:
  - Passes `--skip-bundle-budget` in Phase 1 `repo checks` and calls `runPostBuildBundleBudget(ROOT, mainRes.output, noBuild)` immediately after Phase 2a Turbo completes (keeping `run-check.ts` under its frozen 700 LOC `max-loc` cap at 698 LOC).
- **`tools/check/src/cli.test.ts`** and **`tools/check/src/ratchets/ratchets.test.ts`**:
  - Added regression tests covering `runAll(tmp, { skipBundleBudget: true })` (stale oversized `dist/` skipped while `max-loc` still catches violations), `didWebBuildSucceed` (cache miss/hit, ANSI escapes, failed web build, unrelated packages), and `runPostBuildBundleBudget` (stale `dist/` ignored when web did not build or `--no-build`, `requireDist: true` enforced after `@arcward/web:build`).

## Verification

- `pnpm --filter @arcward/tool-check run lint` (`biome check .`)
- `pnpm --filter @arcward/tool-check run typecheck` (`tsc --noEmit`)
- `CI=true pnpm --filter @arcward/tool-check run test:node`
- Full `CI=true pnpm install --frozen-lockfile && CI=true pnpm check` recorded on the pull request for the final head commit.
