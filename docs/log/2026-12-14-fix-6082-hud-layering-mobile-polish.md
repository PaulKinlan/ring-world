# 2026-12-14 — `fix(web,ui)` HUD Layering, Mobile `390x844` Polish & Discovery Observer (`#6082`)

- **Branch:** `antigravity/fix-6082-hud-layering-mobile-polish`
- **Issue:** `#6082`
- **Pull request:** `#6083`

## Summary of Changes

1. **HUD z-ladder elevation (`var(--aw-z-hud-popover, 50)` above `#arcward-ui` resting rung `30`):**
   - `apps/web/src/photo-mode/hud-css.ts`: elevate `.aw-photo-overlay:has(.aw-photo-drawer:not([hidden]))` to `var(--aw-z-hud-popover, 50)`.
   - `apps/web/src/lore-decoder/clue-ui.ts`: elevate `.aw-lore-clue` host from pill rung (`15`) to `var(--aw-z-hud-popover, 50)`.
   - `apps/web/src/tool-dock/discovery-css.ts`: elevate `.aw-fl-next` prompt host from `15` to `var(--aw-z-hud-popover, 50)`.
   - `apps/web/src/pump-basin/ui.ts`: elevate `.aw-pump-basin[open]` onto `var(--aw-z-hud-popover, 50)`.
   - `apps/web/src/upcoming/panel.ts`: elevate `.aw-upcoming.aw-upcoming-floating[open]` and `.aw-upcoming.aw-upcoming-floating:has(> details[open])` onto `var(--aw-z-hud-popover, 50)`.

2. **Mobile `390x844` top-center coordination, collapsed restraint, a11y & `>= 44 px` touch targets:**
   - Coordinated top-center launcher offsets via CSS custom properties & `:has(...:not([hidden]))` yield rules across `apps/web/src/options-drawer/styles.ts` (`.aw-opt-trigger`), `apps/web/src/ring-atlas/boot.ts` (`.aw-atlas-trigger`), and `apps/web/src/tool-dock/discovery-css.ts` (`.aw-fl-next`) across desktop and `<= 980px` / `<= 720px` viewports while preserving existing desktop top-pill offsets (`60px` / `108px` / `152px` / `196px` and `82px` / `122px`).
   - `apps/web/src/field-guide/styles.ts`: moved `@media (max-width: 820px) { .aw-fg-host }` from `top: 368px` to `top: 422px` so it does not collide with `.aw-eh-host`, and raised mobile/coarse controls to `min-height: 44px`; updated `apps/web/src/field-guide/species-panel.ts` `.aw-fg-sp-btn` to `min-height: 44px` on `(max-width: 600px), (pointer: coarse)`.
   - Raised coarse/mobile interactive targets to `>= 44 px` across `apps/web/src/options-drawer/styles.ts`, `apps/web/src/photo-mode/hud-css.ts` (`.aw-photo-btn`, `.aw-tan-handle`, `.aw-tan-btn`), `apps/web/src/lore-decoder/clue-ui.ts`, `apps/web/src/ring-atlas/boot.ts`, `apps/web/src/tool-dock/discovery-css.ts`, `apps/web/src/pump-basin/ui.ts`, and `apps/web/src/upcoming/panel.ts`.
   - `apps/web/src/pump-basin/ui.ts`: switched `<details class="aw-pump-basin">` default to collapsed (`root.open = false`), clamped mobile `max-width: min(320px, calc(100dvw - 24px))`, and added `@media (prefers-reduced-motion: reduce)` and `@media (forced-colors: active)` system-color overrides.

3. **Targeted `MutationObserver` filtering & synchronous drain (`apps/web/src/tool-dock/discovery-goals.ts`):**
   - Added `hasRelevantDiscoveryMutation(records)` to ignore unrelated `document.body` mutations, non-tool-dock `[open]` attribute toggles, and internal mutations under `.aw-tooldock-discovery` / `.aw-fl-next`.
   - Added `finishDomSync()` calling `observer?.takeRecords()` inside both `finally` blocks before clearing `syncingDom = false` so DOM updates performed by `syncDiscoveryGroup()` never re-trigger the observer.

4. **Regression tests & scope hygiene:**
   - Added/updated unit tests in `pump-basin.test.ts`, `upcoming/model.test.ts`, `discovery-goals.test.ts`, `field-guide.test.ts`, `photo-mode.test.ts`, `then-and-now.test.ts`, `options-drawer.test.ts`, `ring-atlas.test.ts`, and `journey-clue.test.ts`.
   - Added Playwright real-DOM & `390x844` layout/z-index/44px assertions in `photo-mode.browser.test.ts`, `ring-atlas.browser.test.ts`, `pump-basin.browser.test.ts`, `upcoming/boot.browser.test.ts`, and `journey-clue.browser.test.ts` (pending Stage 2 `[chromium-slot]` execution).
   - Untouched: `packages/core`, `pnpm-lock.yaml`, `apps/web/src/skeleton/**`, `apps/web/src/exploration-history/**`.
