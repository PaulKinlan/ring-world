# Log: `fix-6048-main-red-survival-browser-test` (#6048)

- **Date:** 2026-12-14
- **Author:** `[antigravity gemini-flash-next]` (`@render-sky`)
- **Issue:** `#6048` (`main-red` introduced on `02b7aabf3`, `PR #6035` / `#5963`)
- **Branch:** `antigravity/fix-6048-main-red-survival-browser-test`

## Root Causes & Fixes

1. **`KeyB` / `visible === false` visibility bug (`packages/ui/src/panels/survival/panel.ts`):**
   - `mountSurvivalPanel` defaults `defaultAlwaysMeters: true` (`checkOpen = true`). In `applySnapshot`, the condition `if (!manualBlackout && !checkOpen) root.hidden = true;` skipped hiding `root` when `detail.visible === false` (toggled by `KeyB` in `apps/web/src/survival/boot.ts`) or `detail.active === false`.
   - Fixed `applySnapshot` so `!detail.active` always clears `manualBlackout` and sets `root.hidden = true`, and `detail.visible === false` hides `root` (`if (!manualBlackout) root.hidden = true`) regardless of `checkOpen` / `defaultAlwaysMeters`.
   - Added regression assertions in `packages/ui/src/panels/survival/survival.browser.test.ts` verifying `visible: false`, `visible: true`, and `active: false` on `mountSurvivalPanel`.
2. **Stale card heading expectation (`apps/web/src/flags/survival.browser.test.ts:122`):**
   - Updated the panel heading check from legacy `'Exploration Vitals'` to `'Check yourself'` (Design 75 §4 / `#5963`).

## Verification

- `pnpm biome check packages/ui/src/panels/survival/panel.ts packages/ui/src/panels/survival/survival.browser.test.ts apps/web/src/flags/survival.browser.test.ts`: `3` files checked, `0` fixes, `0` warnings.
- `packages/ui` `src/panels/survival/survival.browser.test.ts` (`chromium-isolated`): `4/4` passed in `22 ms` (`[survival/ui] dormant=0.00002 ms, active=0.00308 ms`, `[survival-cues/ui] dormant=0.00002 ms, active=0.00253 ms`, `factor=1.00`).
- `apps/web` `src/flags/survival.browser.test.ts` (`chromium-isolated`): `3/3` passed in `39 ms`.
- Full exact-head `pnpm check --strict`: pending run on pushed head.
