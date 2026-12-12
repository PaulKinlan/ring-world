# Session log — #5455: Feature-flag lifecycle governance in `apps/web` & `tools/check`

**Date:** 2026-12-12
**Issue:** `#5455` (`Closes #5455`, `Refs #5422`)
**Agent:** Antigravity Gemini (`render-sky`)
**Branch:** `antigravity/infra-5455-flag-lifecycle-governance`

## Problem & Architecture Decision

`docs/tasks/infra-flag-lifecycle-governance.md` originally placed `lifecycle.ts` inside `apps/web/src/flags/lifecycle.ts` and excluded it only from `apps/web/src/skeleton/flags.ts`. Empirical testing caught two immediate blockers outside `#5455`'s `owns`:
1. `pnpm --filter @arcward/web build` failed in Rolldown with 3 `[MISSING_EXPORT] "default" is not exported by "src/flags/lifecycle.ts"` errors from `apps/web/src/living-explore/configure.ts:27`, `apps/web/src/options-drawer/boot.ts:105`, and `apps/web/src/ringworld-flight/compose.ts:111`.
2. `apps/web/src/flags/clean-view-coverage.test.ts:8` globs `['./*.ts', '!./*.test.ts']` and passes directly into `allFlags(FLAG_MODULES)`, throwing `TypeError: ./lifecycle.ts: a flag file must default-export a FeatureFlag`.

Per `@coordinator` decision (`#13359`), Option 2 was selected: place `flag-lifecycle.ts` and `flag-lifecycle.test.ts` cleanly in `apps/web/src/skeleton/` alongside `flags.ts`, preserving `apps/web/src/flags/*.ts` as strictly `export default FeatureFlag`-only (`174/174` files) with zero edits outside `#5455` + `docs/tasks/infra-flag-lifecycle-governance.md`.

## Changes

- **`apps/web/src/skeleton/flag-lifecycle.ts` & `flag-lifecycle.test.ts`:**
  - Exports `FLAG_LIFECYCLE_STAGES = ['experimental', 'opt-in', 'core', 'deprecated']`, `FlagLifecycleStage`, `FlagLifecycleMeta`, `FlagLifecycleInput`, `isFlagLifecycleStage`, `isValidFlagReviewDate`, `validateFlagLifecycle`, and `inferLegacyStage`.
- **`apps/web/src/skeleton/flags.ts`:**
  - Extends `FeatureFlag` with optional `stage?: FlagLifecycleStage`, `ownerIssue?: number`, and `reviewBy?: string` via type-only import (`0` runtime impact).
- **`tools/check/src/flag-lifecycle.ts` & `flag-lifecycle.test.ts` & `cli.ts`:**
  - Freezes all `174` pre-existing flag filenames on `origin/main` (`1f8890da6`) in `LEGACY_UNSTAGED_FLAGS`.
  - Adds `checkFlagLifecycle(root)` wired into `runAll(root)` inside `withRepoSnapshot`: requires `stage` on all new flags, requires positive integer `ownerIssue` and forbids default-on (`defaultEnabled: true` / `defaults`) for `'experimental'` and `'deprecated'`, validates strict `YYYY-MM-DD` dates on `reviewBy`, and checks stale entries in `LEGACY_UNSTAGED_FLAGS`.
- **`docs/tasks/infra-flag-lifecycle-governance.md`:** Updated paths (`apps/web/src/skeleton/flag-lifecycle.{ts,test.ts}`) per `@coordinator` `#13359`.

## Measurements & Verification

- `LEGACY_UNSTAGED_FLAGS` baseline count: `174` files (`apps/web/src/flags/*.ts`, `0` unowned glob exclusions needed).
- `@arcward/tool-check` (`node` tests + `cli.ts`) + `@arcward/web` (`build`, `typecheck`, `flag-lifecycle`, `clean-view-coverage`, `flags`, `flags-doc`, `bundle-diet`, `flag-registry-single-source`) verification recorded after off-GPU `TURBO_FORCE=true pnpm check --strict --browser=none`.
