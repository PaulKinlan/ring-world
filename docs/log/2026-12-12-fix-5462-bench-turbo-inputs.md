# Log: #5462 — Track `$TURBO_ROOT$/assets/models/**` and `$TURBO_ROOT$/assets/surfaces/**` in `tools/bench/turbo.json`

- **Tool / Model:** Antigravity (Gemini)
- **Issue:** Closes #5462
- **Branch:** `antigravity/fix-5462-bench-turbo-inputs` (from `origin/main` `7462935ff`)
- **Date:** 2026-12-12

## Problem

`tools/bench` tests (`src/models.test.ts`, `src/server.test.ts`, `visual/visual.test.ts`, and `gpu-checks/render-surface-materials.ts`) read runtime assets from `<repo>/assets/models/**` and `<repo>/assets/surfaces/**`, but `tools/bench/turbo.json` did not declare `"$TURBO_ROOT$/assets/models/**"` or `"$TURBO_ROOT$/assets/surfaces/**"` in the `inputs` arrays of `test`, `test:node`, or `test:browser`. Once root `turbo.json` drops those from `globalDependencies` (#5443), direct `turbo run test:node --filter=@arcward/tool-bench` after asset edits could return stale cache hits.

## Changes

- **`tools/bench/turbo.json`**:
  - Added `"$TURBO_ROOT$/assets/models/**"` and `"$TURBO_ROOT$/assets/surfaces/**"` to `tasks.test.inputs`, `tasks["test:node"].inputs`, and `tasks["test:browser"].inputs` (leaving `typecheck` and `lint` inputs untouched so binary asset edits do not invalidate static analysis caches).
- **`tools/bench/src/turbo-inputs.test.ts`** (new):
  - Regression test verifying both asset globs are present on `test`, `test:node`, and `test:browser` and excluded from `typecheck` and `lint`.

## Verification

- `pnpm --filter @arcward/tool-bench run lint` (`biome check .`)
- `pnpm --filter @arcward/tool-bench run typecheck` (`tsc --noEmit`)
- `pnpm --filter @arcward/tool-bench exec vitest run src/turbo-inputs.test.ts`
- Full `CI=true pnpm install --frozen-lockfile && CI=true pnpm check` recorded on the pull request for the final head commit.
