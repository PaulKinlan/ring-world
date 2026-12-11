# 2026-12-11 — Fix `main-red` `#5117` Dialog `@starting-style` Touch-Target Shrink

- **Tool / Model:** Antigravity (`gemini-pro`)
- **Branch:** `antigravity/fix-5117-dialog-motion-no-scale`
- **Issue:** Closes `#5117`

## Root Cause

`PR #5065` (`cf6bf5288`) introduced `@starting-style` `scale: 0.985` + `transition: opacity 0.16s ease, scale 0.16s ease` in `packages/ui/src/dialog-motion.ts:17-29`, `apps/web/src/field-guide/boot.ts:458-470`, and `apps/web/src/expedition-journal/boot.ts:598-610`. Because browser suites that measure dialog buttons within the 160 ms entry transition (`apps/web/src/field-guide/field-guide.browser.test.ts:283` and `apps/web/src/flag-hub/flag-hub-v2.browser.test.ts:413`) read scaled bounding rects (`36 * 0.985 = 35.46 < 36`), both failed deterministically on `origin/main` (`cf6bf5288`..`3c58c3db2`).

## Fix

- Removed `scale: 0.985` / `scale: 1` from `dialogEntryMotionCss()` in `packages/ui/src/dialog-motion.ts`, `.aw-fg-dialog[open]` in `apps/web/src/field-guide/boot.ts`, and `dialog.aw-ej-dialog[open]` in `apps/web/src/expedition-journal/boot.ts` so dialog entry animates pure GPU-composited `opacity: 0.01 -> 1` with zero frame-0 geometry scaling.
- Updated `packages/ui/src/dialog-motion.test.ts` to assert opacity-only entry and reject `scale:` in `dialogEntryMotionCss`.

## Verification

- **5x Chromium Repeat (`field-guide.browser.test.ts` + `flag-hub-v2.browser.test.ts`):** `5/5` runs × `2/2` files passed (`6.21 s`, `2.78 s`, `3.74 s`, `2.35 s`, `2.21 s`).
- **Full Uncached `pnpm check` (`0` cached across all tasks, `125 s`):**
  - `repo checks`: `19/19` passed (`5.7 s`)
  - `@arcward/ui`: `lint` (`275` files, `540 ms`), `typecheck` PASS, `test:node` `68/68` (`333/333`, `2.45 s`), `test:browser` **`55/55` (`306/306`, `15.44 s`)**
  - `@arcward/web`: `lint` (`1232` files, `2 s`), `typecheck` PASS, `build` (`2626` modules), `test:node` `330/330` (`1953/1953`, `25.29 s`), `test:browser` `chromium-isolated` **`113/113` (`364/364`, `50.26 s`)** + `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` (`72 passed | 2 skipped (74)`, `14.60 s`)**

