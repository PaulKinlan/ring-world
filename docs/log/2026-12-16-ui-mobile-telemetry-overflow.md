# Mobile Portrait Telemetry & Bottom-Left Viewport Fit (#6781, Refs #6503, #5374)

Fix for `#6781`: on `390x844` portrait viewports during a first visit (without `?telemetry=off`), the expanded `.aw-p-telemetry-notice` `.aw-privacy-card` (`246.94 px`) stacked above `.aw-bottom-left` inside `@media (max-width: 640px)` alongside tall `.aw-top-left` / `.aw-top-right` rails (`~464 px`), pushing `.aw-bottom-left` encounter cards (such as `.aw-water-house` + `.aw-p-time`) `62.7 px` below the `844 px` viewport fold (`top: 731.36, bottom: 906.70`).

## Root Cause & Fix (`packages/ui/src/`)

- [mobile-portrait-style.ts](../../packages/ui/src/mobile-portrait-style.ts) & [style.ts](../../packages/ui/src/style.ts):
  - Extracted `@media (max-width: 640px)` portrait CSS into `MOBILE_PORTRAIT_CSS` so `style.ts` shrinks cleanly (`<= 1240` LOC cap).
  - Updated `@media (max-width: 640px)` `.aw-ui` grid row sizing from unconstrained `auto` tracks to `minmax(0, auto) minmax(0, 1fr) minmax(0, auto) minmax(0, auto)` with `max-height: 100%` and `min-height: 0` on `.aw-area`.
  - Added `@media (max-width: 640px) and (min-height: 521px)` `flex: 0 0 auto` on `.aw-area` children and bounded scrolling (`overflow-y: auto; overscroll-behavior: contain`) with symmetric height budgets so `top + br + bl + gaps <= 100dvh` (`max(var(--aw-br-h, 0px), var(--aw-rh-privacy, 0px))` capped at `260 px`, plus `180 px` time/captions or `260 px` encounter/multi-panel reserve), leaving `@media (min-width: 641px)` and compact landscape `@media (max-width: 640px) and (max-height: 520px)` untouched.
- [telemetry-notice/panel.ts](../../packages/ui/src/panels/telemetry-notice/panel.ts):
  - Added compact `@media (max-width: 640px)` expanded-card spacing and `max-height: min(210px, 26dvh)` scroll containment strictly before `@media (prefers-reduced-motion: reduce)` and `@media (forced-colors: active)`, keeping zero `!important`, zero `.aw-ui[hidden]`, and `>= 44 px` coarse-pointer touch targets intact.
- Regression tests added in [style.test.ts](../../packages/ui/src/style.test.ts) and [layout-overlap.browser.test.ts](../../packages/ui/src/layout-overlap.browser.test.ts).

## Verification Status

- **Stage 1 (off-GPU, `0` Chromium):** `biome check`, `pnpm --filter @arcward/ui typecheck`, `pnpm --filter @arcward/ui test:node` (`73/73` files, `373/373` tests), and `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` passed prior to Stage-2.
- **Stage 2 (Chromium real-browser verification):**
  - `@arcward/ui test:browser`: `57/57` files, `335/335` tests passed in `4.72 s` (`layout-overlap.browser.test.ts` `16/16` including `390x844` tall-top-rail + expanded privacy + `176 px` / `320 px` encounter card, `captions.browser.test.ts` `8/8`, `a11y.browser.test.ts` `6/6`, `mobile-layout.browser.test.ts` `22/22`).
  - Live `apps/web` Water House doorway arrival (`390x844`, first visit without `?telemetry=off`): `.aw-top-right` capped at `8..312`, expanded `.aw-p-telemetry-notice` at `371.42..581.42` (`210 px`), `.aw-water-house` at `587.42..762.77` (`0 px` clipping, vs `731.36..906.70` before), `.aw-p-time` at `766.77..804.52`, `.aw-bottom-left` `bottom: 836 <= 844`, `0` overlap.
  - Full `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check` executed on the final commit before marking ready.
