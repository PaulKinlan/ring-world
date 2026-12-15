# 2026-12-15 — Feat #6625: Progressive `document.startViewTransition` on Solo `/r/*` SPA Ring Swaps (Refs #5374, #4799)

- **Role:** `[antigravity light]`
- **Issue:** #6625 (Refs #5374, #4799)
- **Branch:** `antigravity/feat-spa-ring-view-transition` (from `origin/main@e37f7a85a`)

## Summary of Changes
1. **Progressive View Transition wrapper & CSS in `apps/web/src/skeleton/spa-ring-nav.ts` (`582` LOC <= `600`):**
   - Added `SPA_RING_VIEW_TRANSITION_TYPE = 'ring-swap'`, `SPA_RING_VIEW_TRANSITION_DURATION_MS = 180` (`<= 220 ms`), `SPA_RING_VIEW_TRANSITION_STYLE_ID = 'aw-spa-ring-vt-style'`, and `SPA_RING_VIEW_TRANSITION_CSS` (opacity-only zero-CLS cross-fade with `pointer-events: none`, separate `:active-view-transition-type(ring-swap)` and `html[data-aw-vt="ring-swap"]` rule blocks for Chrome 111–124 + Chrome 125+ compatibility, and `@media (prefers-reduced-motion: reduce), (forced-colors: active)` override).
   - Lazily installs `<style id="aw-spa-ring-vt-style">` into `document.head` via `textContent` on first supported swap (`0 B` cold-boot / `index.html` impact, `0` new chunks in `bootClosure` / `jsAssets`).
   - Added `evaluateSpaRingViewTransition` gating strictly OFF on:
     - explicit opt-out (`viewTransition: false`),
     - unsupported browsers (no `document.startViewTransition`),
     - hidden / prerendered tabs (`visibilityState !== 'visible'`),
     - `prefers-reduced-motion: reduce` (`matchMedia` or `html`/`body.aw-reduced-motion`),
     - `forced-colors: active`,
     - Clean View (`html.aw-clean`, `body.aw-clean`, `.aw-ui.aw-clean` / `.aw-clean`, entering/exiting `?clean=1|true`, or `?benchShot=1`; also skips animating if `updateRing` enters Clean View mid-swap),
     - re-entrant invocation inside an active update callback.
   - Guaranteed `0` double-navigation across `{ update, types }` -> callback fallback, post-update throws, and null returns; added monotonic per-app sequence gating (`latestNavSeq`) and `skipTransition()` cancellation for rapid overlapping swaps, plus silent AbortError settlement and unconditional `data-aw-vt` cleanup.
2. **Tests:**
   - Added `apps/web/src/skeleton/spa-ring-nav-vt.test.ts` (unit coverage for CSS invariants, happy path, every bypass gate, re-entrancy, zero-double-navigation throw matrix, overlapping async swaps, and mid-swap Clean View entry).
   - Added `apps/web/src/skeleton/spa-ring-nav.browser.test.ts` (real Chromium test exercising native `document.startViewTransition` on solo `/r/*` swaps + Clean View / Reduced Motion synchronous bypass).
   - Preserved `apps/web/src/skeleton/spa-ring-nav.test.ts` unchanged (`8/8` passing, `0` regressions).

## Verification
- Stage 1 (`0` Chromium, `0dcd05fd0`): `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` — **`pnpm check passed on 0dcd05fd0 in 39 s`** (`repo checks` `24/24` in `5.0 s`, `@arcward/web` `4/4` uncached in `33.5 s`: `lint` `1813` clean, `typecheck`, `build`, `test:node` `473/473` files / `2879/2879` tests, `bundle-budget: passed`).
- Stage 2 (full browser `pnpm check --strict` merged onto `origin/main@7ebc39a3d`, incl. real Chromium `spa-ring-nav.browser.test.ts` + full `@arcward/web` browser suite): recorded in the exact-head PR receipt comment on `PR #6629`.
