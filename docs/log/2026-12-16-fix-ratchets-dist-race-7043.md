# 2026-12-16: Fix `ratchets.test.ts` race with concurrent `@arcward/web:build` (#7043)

- **Task / Issue:** `#7043` (`found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-ratchets-dist-race-7043`
- **Base `origin/main`:** `d0713961d` (branched from `add89abff`, merged `origin/main@d0713961d`)

## Root cause

In Phase 2a of `pnpm check`, `@arcward/tool-check:test:node` runs concurrently with `@arcward/web:build`. Inside `tools/check/src/ratchets/ratchets.test.ts`, the `performance on warm RepoSnapshot` test invoked `runRatchets(REPO_ROOT, opts)` without `skipBundleBudget: true`, causing `checkBundleBudget` to read `apps/web/dist/index.html` mid-rebuild and intermittently fail with missing hashed asset errors.

## What changed

- `tools/check/src/ratchets/ratchets.test.ts`:
  - Pass `skipBundleBudget: true` in `performance on warm RepoSnapshot` so the 4 source ratchets (`dependency-budget`, `default-flags-ceiling`, `max-loc`, `dead-code`) benchmark cleanly without racing live `apps/web/dist/` writes.
  - Add regression test verifying `skipBundleBudget: true` isolates `runRatchets` from transient `apps/web/dist/` mismatches while default `runRatchets` still catches them (`bundle-budget` unit tests and post-build `runPostBuildBundleBudget` remain 100% intact).

## Checks & measurements

- `pnpm --filter @arcward/tool-check test:node`: `33/33` test files (`242/242` tests) passed (`src/ratchets/ratchets.test.ts` `15/15` incl. `#7043` regression test in `923ms`).
- Stage-1 (`978000236`, `origin/main@add89abff`): `pnpm check passed on 978000236 in 21 s` (`env -u CI pnpm check --strict --browser=none`, `repo checks` `24/24` in `8.3 s`, `@arcward/tool-check` lint/typecheck/`test:node` `33/33` `242/242` uncached in `12.4 s`, `0` Chromium).
- Stage-2 (`origin/main@d0713961d`): exact-head `pnpm install --frozen-lockfile && env -u CI pnpm check` (`@arcward/tool-check` has no browser tests; full check completes without running stray Chromium).
