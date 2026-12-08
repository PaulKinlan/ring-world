# 2026-12-08 fix-228-survey-flag-dup-ui

Tool: Antigravity (Gemini 4 Neon). Issue #228 (`found`, `size-S`, `bug`), branch
`antigravity/fix-228-survey-flag-dup-ui`.

## What I did

- Updated `apps/web/src/flags/survey-pointer.ts` to skip mounting a standalone `.aw-ui`
  overlay (`z-index: 20`) when `app.flags` already includes `ui-onboarding-and-privacy`,
  preventing a duplicate `survey-readout` panel from burying the `Share` pill and
  overlapping the shared overlay's readout.
- Added browser regression tests in `apps/web/src/flags/survey-pointer.browser.test.ts`
  verifying both combined-flag deduplication and standalone `?flags=survey-pointer`
  mounting.

## Checks

- `pnpm --filter @arcward/web exec biome check --write .` + `typecheck` + `build`: PASS.
- `pnpm --filter @arcward/web exec vitest run src/flags/survey-pointer.browser.test.ts`: PASS (2/2 tests).
- `node tools/check/src/cli.ts`: PASS (layers, imports, determinism, task files).
