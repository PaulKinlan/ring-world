# Mobile Portrait Telemetry & Bottom-Left Viewport Fit (#6781, Refs #6503, #5374)

Fix for `#6781`: on `390x844` portrait viewports during a first visit (without `?telemetry=off`), the expanded `.aw-p-telemetry-notice` `.aw-privacy-card` (`246.94 px`) stacked above `.aw-bottom-left` inside `@media (max-width: 640px)` alongside tall `.aw-top-left` / `.aw-top-right` rails (`~464 px`), pushing `.aw-bottom-left` encounter cards (such as `.aw-water-house` + `.aw-p-time`) `62.7 px` below the `844 px` viewport fold (`top: 731.36, bottom: 906.70`).

## Root Cause & Fix (`packages/ui/src/`)

- [mobile-portrait-style.ts](../../packages/ui/src/mobile-portrait-style.ts) & [style.ts](../../packages/ui/src/style.ts):
  - Extracted `@media (max-width: 640px)` portrait CSS into `MOBILE_PORTRAIT_CSS` so `style.ts` shrinks cleanly (`<= 1240` LOC cap).
  - Updated `@media (max-width: 640px)` `.aw-ui` grid row sizing from unconstrained `auto` tracks to `minmax(0, auto) minmax(0, 1fr) minmax(0, auto) minmax(0, auto)` with `max-height: 100%` and `min-height: 0` on `.aw-area`.
  - Added `@media (max-width: 640px) and (min-height: 521px)` `flex: 0 0 auto` on `.aw-area` children and bounded scrolling (`overflow-y: auto; overscroll-behavior: contain`) with symmetric height budgets so `top + br + bl + gaps <= 100dvh` (`max(var(--aw-br-h, 0px), var(--aw-rh-privacy, 0px))` capped at `260 px`, plus `100 px` time-only or `260 px` encounter/multi-panel reserve), leaving `@media (min-width: 641px)` and compact landscape `@media (max-width: 640px) and (max-height: 520px)` untouched.
- [telemetry-notice/panel.ts](../../packages/ui/src/panels/telemetry-notice/panel.ts):
  - Added compact `@media (max-width: 640px)` expanded-card spacing and `max-height: min(210px, 26dvh)` scroll containment strictly before `@media (prefers-reduced-motion: reduce)` and `@media (forced-colors: active)`, keeping zero `!important`, zero `.aw-ui[hidden]`, and `>= 44 px` coarse-pointer touch targets intact.
- Regression tests added in [style.test.ts](../../packages/ui/src/style.test.ts) and [layout-overlap.browser.test.ts](../../packages/ui/src/layout-overlap.browser.test.ts).

## Verification Status

- **Stage 1 (off-GPU, `0` Chromium):** `biome check`, `pnpm --filter @arcward/ui typecheck`, `pnpm --filter @arcward/ui test:node`, and `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` run prior to Draft PR.
- **Stage 2 (`[chromium-slot]` pending):** Real-browser `layout-overlap.browser.test.ts`, `a11y.browser.test.ts`, `390x844` / `768x432` / `1280x720` verification, and full `pnpm check` run cleanly once granted `[chromium-slot]`.
