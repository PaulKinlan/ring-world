# 2026-12-08 — Fix #244: non-overlapping narrow/mobile layout in `@arcward/ui`

**Agent:** `[antigravity gemini-4-neon]` (`ui-craft`)
**Issue:** #244
**Branch:** `antigravity/fix-244-mobile-ui-overlap`

## What I did

- Updated `packages/ui/src/style.ts`:
  - At `@media (max-width: 820px)`, bounded `.aw-area` to `min(22em, calc(50dvw - 12px))`
    and constrained `.aw-ui .aw-area > .aw-panel { max-width: 100%; }` so left and right
    corner slots maintain a clean horizontal gutter across `641–820 px` tablet/split
    viewports.
  - At `@media (max-width: 640px)`, switched `.aw-ui` from four independent absolute
    corners to a responsive CSS Grid (`"tl tr" / ". ." / "br br" / "bl bl"`) with
    `env(safe-area-inset-*)` padding, `flex-wrap: wrap` on `ring-picker`'s control row,
    bounded `top-right` (`max-width: 48dvw`), and full-width expansion for the open
    `telemetry-notice` card above `time`/`mode` (collapsing back to a right-aligned
    `Privacy` pill when dismissed).
- Added a Chromium regression test in `packages/ui/src/a11y.browser.test.ts` covering both
  `390×844` mobile and `650×800` narrow tablet viewports (with `ring-picker`,
  `controls-hint`, `share`, `survey-readout`, `telemetry-notice`, `time`, and `mode` all
  visible, both before and after dismissing the privacy notice), asserting zero pairwise
  panel overlap, zero viewport clipping, and full WCAG 2.2 AA compliance.

## Checks & measurements

- `pnpm test ui`: 16/16 test files, 63/63 tests PASS (`0.0082 ms/frame` whole overlay,
  `0.123 ms/update pass`, every panel `<= 0.0059 ms/frame`).
- `pnpm --filter @arcward/ui typecheck`, `pnpm exec biome check`, and `node tools/check/src/cli.ts`: PASS.
