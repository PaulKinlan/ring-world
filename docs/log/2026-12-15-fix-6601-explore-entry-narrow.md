# 2026-12-15 — Keep Explore with others clear of compass in narrow desktop layout (`#6601`)

- **Author:** `[antigravity render-post]`
- **Issue:** `#6601`
- **Branch:** `antigravity/fix-6601-explore-entry-narrow`

## Root Cause

In `apps/web/src/shared-world/entry.ts`, `SHARED_WORLD_ENTRY_CSS` positioned `.aw-sw-entry` at `top: 64px` by default and pulled it up unconditionally to `top: 52px` inside `@media (max-height: 450px)`. Meanwhile, the centered compass (`.aw-panel.aw-p-compass` in `packages/ui/src/panels/compass/panel.ts`) remains visible whenever `width > 720px` without `.aw-ui.aw-phone`, occupying `y = 12..65.6px` at `z-index: 30` (above `.aw-sw-entry`'s `var(--aw-z-hud-pill, 15)`).

As a result:
1. At `844×390` on a fine pointer (`no-ui-mobile-layout`), `@media (max-height: 450px)` placed `.aw-sw-entry` at `top: 52px` — `13.6px` behind the centered compass (`y = 12..65.6px`).
2. Even on taller desktop viewports (`1440×900`), `top: 64px` grazed the `65.6px` bottom edge of the compass.
3. During GPU device-loss recovery, `#boot-message` (`apps/web/index.html`, `top: 68px`, `z-index: 28`) could also obscure `.aw-sw-entry`.
4. `apps/web/src/shared-world/entry.browser.test.ts` previously tested against a synthetic `36px`-tall compass (`y = 12..48`) instead of the real `53.6px` compass (`y = 12..65.6`).

## Changes

- **`apps/web/src/shared-world/entry.ts` (`SHARED_WORLD_ENTRY_CSS`):**
  - Updated base `.aw-sw-entry` offset to `top: calc(max(12px, env(safe-area-inset-top, 0px)) + 60px)` (`72px` at zero safe-area inset -> `6.4px` clean gap below the `65.6px` compass, zero layout shift on mount).
  - Scoped the `@media (max-height: 450px)` `top: 52px` compact offset strictly to viewports where the compass is hidden (`@media (max-height: 450px) and (max-width: 720px)` and `:where(body:has(.aw-ui.aw-phone)) .aw-sw-entry`), keeping `(0, 1, 0)` specificity so sibling top-center pills (`.aw-live-presence`, `.aw-first-light`, `.aw-oneill-pill`, `.aw-sd-host`) still stack cleanly at `108px+`.
  - Added `body:has(#boot-message:not([hidden])) .aw-sw-entry` (`top: calc(max(12px, env(safe-area-inset-top, 0px)) + 156px)`) and card `max-height` bounds (`calc(100dvh - 126px)` at `max-height: 450px`, `calc(100dvh - 220px)` during `#boot-message` recovery) so both healthy and GPU device-loss recovery states stay unobstructed and inside `844×390`.
  - Preserved Clean View suppression, `forced-colors`, canonical HUD z-index ladder (`var(--aw-z-hud-pill, 15)` / `var(--aw-z-hud-popover, 50)`), zero `!important`, and zero JS layout reads.
- **`apps/web/src/shared-world/entry.test.ts` & `entry.browser.test.ts`:**
  - Updated CSS assertions and added `844×390` fine-pointer desktop tests against the real `240×53.6px` (`y = 12..65.6`) compass in both healthy and `#boot-message` GPU recovery states, plus `844×390` `.aw-ui.aw-phone` landscape, `390×844` portrait, `1440×900` wide desktop, and opened disclosure card bounds checks.

## Verification

- **Stage 1 (`0` Chromium, `pnpm check --strict --browser=none`):**
  - `repo checks` (`24/24`): passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, wasm-bounds, no-innerhtml, no-aw-ui-hidden, ui-hygiene, hud-z-ladder, ip-hygiene, content-manifest, test-hygiene, pr-quality-guards, flag-lifecycle, shared-browser-sync, no-model-names, ratchets`).
  - `@arcward/web`: `lint` (`1811` clean), `typecheck`, `build`, `test:node` `472/472` files / `2871/2871` tests (`entry.test.ts` `6/6`).
  - `bundle-budget`: passed.
  - Source LOC cap: `apps/web/src/shared-world/entry.ts` `504 <= 600`.
- **Stage 2 (full `pnpm check --strict` with Chromium browser suites, incl. `entry.browser.test.ts` at `844×390` healthy + recovery + `.aw-phone` + `1440×900` + `390×844`):** pending `[chromium-slot]`.
