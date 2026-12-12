# 2026-12-12: Fix Linux Headless HUD Top-Left / Bottom-Left Synchronous Rail Bound (`#5525`)

Resolved the `188.078125px` vs. `185px` synchronous first-paint overlap failure reported in `#5525` for `packages/ui/src/layout-overlap.browser.test.ts:327,407` on Linux Playwright headless Chromium (`chromium_headless_shell`).

## Root Cause

1. **Synchronous CSS first-paint fallback underestimation (`packages/ui/src/style.ts:482`):** In `layout-overlap.browser.test.ts:327,407` (and on initial paint before `ResizeObserver` writes `--aw-tl-h`), `.aw-bottom-left`'s `max-height` falls back to `var(--aw-lh-ring) [58px] + var(--aw-lh-controls) [100px] + 14px = 172px`, placing `blRect.top` at `12 + 172 = 184px` (`blRect.top + 1 = 185px` assertion bound at `1440x900`).
2. **Linux sans-serif 3-line wrapping & ascent variance (`packages/ui/src/panels/controls-hint/panel.ts:71,84`, `style.ts:192`):** `.aw-panel.aw-p-controls-hint` clamped width at `26em` (`364px`, narrower than `.aw-area`'s `27.5em`), causing the opening controls hint to wrap onto 3 lines under wider Linux fallback fonts (`DejaVu Sans` / `Liberation Sans`), while `.aw-ui button, .aw-ui select` inherited `line-height: 1.45` without an explicit single-line `line-height` cap. Adding one wrapped line (~`19.6–20px`) pushed `controls-hint` from ~`100px` to ~`120.08px` and `.aw-top-left` `bottom` to `188.078125px` (`> 185px`).

## Fix

- **`packages/ui/src/style.ts`** (`1237 <= 1240` LOC cap):
  - Raised `--aw-lh-controls` synchronous first-paint fallback from `100px` to `124px` (so `blRect.top` starts at `208px` at `1440x900`, leaving clear headroom even on 3-line wrapped hints before `ResizeObserver` settles), and set compact `--aw-lh-controls: 112px` inside `@media (min-width: 641px) and (max-height: 800px)`.
  - Added explicit `line-height: 1.25` on `.aw-ui button, .aw-ui select` (preserving `@media (pointer: coarse)` `44px` tap targets) and `white-space: nowrap` on `.aw-head-label`.
- **`packages/ui/src/panels/controls-hint/panel.ts`**:
  - Widened `.aw-panel.aw-p-controls-hint` `max-width` from `26em` to `27.5em` (matching `.aw-area`) and tightened `.aw-hint-text` to `line-height: 1.35; margin: 0 0 0.4em;` so both 2-line and fallback 3-line hints remain compact (`<= 185px`).
- **Tests:** Added CSS/unit assertions in `packages/ui/src/style.test.ts` and `packages/ui/src/panels/controls-hint/panel.test.ts`, and a Chromium layout regression test in `packages/ui/src/layout-overlap.browser.test.ts` exercising wider/taller fallback font metrics synchronously before `ResizeObserver`.

## Verification

- **Off-GPU strict check (`43f9455f8`):** `TURBO_FORCE=true pnpm check --strict --browser=none` -> `pnpm check passed on 43f9455f8 in 25 s` (`21/21` repo checks `2.5 s`, `7/7` uncached Turbo tasks `21.684s` — `@arcward/ui` `lint` `304` files / `typecheck` / `test:node` `72/72` `361/361`; `@arcward/web` `lint` `1407` files / `typecheck` / `vite build` / `test:node` `375/375` `2302/2302`; `bundle-budget: passed`).
- **Chromium overlap & font-fallback regression (`src/layout-overlap.browser.test.ts` on `dca22b952` merge):** `15/15` passed in `1.43s` (`#5525` wide/taller fallback font metrics test passed in `25ms`, confirming `tlRect.bottom <= 185` and `tlRect.bottom <= blRect.top + 1` synchronously before `ResizeObserver`).
- Final head commit additionally verified via full uncached `ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict` (receipt posted on `PR #5533`).
