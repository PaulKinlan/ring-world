# 2026-12-09: Fix hidden pooled artifact marker CSS specificity (`#1247`)

- **Tool / Model:** Antigravity (`gemini-flash-next`)
- **Issue:** `#1247` (`bug(ui/artifacts): hidden pooled artifact markers stay visible at (0,0) due to CSS specificity mismatch`)
- **Branch:** `antigravity/fix-1247-artifact-marker-hidden`

## Root cause & Fix

- In `packages/ui/src/panels/artifacts/panel.ts`, line 105 styled pooled marker buttons with `.aw-ui button.aw-artifact-marker, .aw-artifact-marker { display: inline-flex; }` (`(0, 2, 1)` specificity), whereas line 133 hid unused pooled buttons with `.aw-artifact-marker[hidden] { display: none; }` (`(0, 2, 0)` specificity), causing hidden markers inside `.aw-ui` to render at `(0, 0)` with `display: flex`.
- Updated `packages/ui/src/panels/artifacts/panel.ts` line 133 to match specificity:
  `.aw-ui button.aw-artifact-marker[hidden], .aw-artifact-marker[hidden] { display: none; }`.
- Added computed-style regression assertions in `packages/ui/src/panels/artifacts/artifacts.browser.test.ts` (TDD red confirmed `expected 'flex' to be 'none'` across all `12` pooled markers when `artifacts: []`, then green after fix).

## Verification

- `pnpm exec biome check packages/ui/src/panels/artifacts/panel.ts packages/ui/src/panels/artifacts/artifacts.browser.test.ts`: PASS (`0` errors, `0` warnings).
- `pnpm --filter @arcward/ui typecheck`: PASS.
- `pnpm --filter @arcward/ui exec vitest run --project node`: `24/24` files (`110/110` tests) PASS.
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/artifacts/artifacts.browser.test.ts src/layout-overlap.browser.test.ts`: `2/2` files (`8/8` tests, `panelUpdate = 0.0004 ms`) PASS.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web build`: PASS.
