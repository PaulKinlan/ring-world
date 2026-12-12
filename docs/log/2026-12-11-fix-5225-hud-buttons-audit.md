# 2026-12-11 — #5225 Audit and fix unresponsive/broken HUD buttons on bare `/`

- **Issue:** #5225
- **PR:** #5242 (`antigravity/fix-5225-hud-buttons-audit`)
- **Author:** `[antigravity gemini-flash-next]` (`player-controller`)

## Summary

Audited bare `/` in real headless Chromium with WebGPU enabled across desktop (`1440×900`, `1280×720`), Fly/Craft mode (`h = 3.1–3.2 km`), and narrow mobile (`390×844`) viewports after `#5224` (`PR #5253`) landed on `main`.

### Post-`#5224` Baseline Check
- Merged `#5224` (`23126d73f`) into branch cleanly (`0` conflicts).
- Verified `Tools` catalog openable items `[3..30]` (including `Signal Cairns`) opened in-page with `hit=true`, `reload=false`, and `0` `pageErrors`.
- Verified `Fauna Guide` dialog inner buttons inside visible bounds checked `8/8` clickable (`blocked: []`).
- Verified `Options -> Ask browser to keep saves` (`data-storage-persistence-ask`): an immediate zero-delay `elementFromPoint` check right after `scrollIntoViewIfNeeded()` hits transient `content-visibility: auto` pre-paint timing, whereas after settling (`~200 ms`), `hitMatches: true` (`BUTTON.aw-opt-btn`) and `clickedOk: true`.

## Root Causes & Fixes

1. **`Share -> Photo` & `Share -> Live` native share deadlock (`apps/web/src/share/actions.ts`, `packages/ui/src/panels/share/panel.ts`)**
   - **Cause:** On headless Chromium, `captureFrame` (`24 ms`, `1440×900`) and PNG `canvas.toBlob` (`84 ms`, `2.28 MB`) succeeded, then `navigator.share({ files: [pngFile] })` hung permanently (`>12.2 s`) because the OS share sheet (`NSSharingServicePicker`) has no interactive window to dismiss. That left `.aw-share-photo` stuck `disabled: true` and `aria-busy="true"`, and clicking `Live` afterwards failed with `InvalidStateError`.
   - **Fix:** Added `invokeNativeWebShare` (`apps/web/src/share/actions.ts`) and `invokeStandaloneShare` (`packages/ui/src/panels/share/panel.ts`) to skip `navigator.share` when `navigator.webdriver === true` and race interactive `navigator.share` calls against a `12_000 ms` timeout (`DEFAULT_NATIVE_SHARE_TIMEOUT_MS` / `STANDALONE_SHARE_TIMEOUT_MS`), falling back cleanly to PNG download + clipboard copy (`"Screenshot saved & link copied"` / `"Live /w/ link copied"`) while restoring `disabled` and `aria-busy`.
   - **Tests added:** `apps/web/src/share/actions.test.ts` (`6/6`), `packages/ui/src/panels/share/panel.test.ts` (`4/4`).

2. **Fly / Craft mode `.aw-p-perf-hud` clipping at `1440×900` & `1280×720` (`packages/ui/src/style.ts`, `packages/ui/src/layout-overlap.browser.test.ts`)**
   - **Cause:** When `.aw-fly-tools` is expanded inside `.aw-p-mode`, `.aw-top-right > .aw-p-perf-hud` ran out of vertical flex height inside `.aw-top-right`, clipping `Copy JSON`, `High`, and `Low`.
   - **Fix:** Balanced `.aw-top-right > .aw-p-mode:has(.aw-fly-tools:not([hidden]))` (`flex: 0 8 auto; min-height: 92px; overflow-y: auto`), `.aw-top-right > .aw-p-perf-hud` (`flex: 0 2 auto; min-height: 0`), `--aw-rh-mode` scaling (`210px`/`120px`/`270px`), and `.aw-panel.aw-p-perf-hud` `max(92px, ...)`.

3. **Narrow `<= 640px` launcher stack & `perf-hud` overlap (`packages/ui/src/style.ts`, `packages/ui/src/layout-overlap.browser.test.ts`)**
   - **Cause:** At `390×844` without `?flags=ui-mobile-layout`, the `#5006` rule suppressing the 5 standalone bottom-left launcher panels (`a11y-settings`, `gear`, `script-decoder`, `transit-ride`, `universe-chart`) when `.aw-p-tool-dock` is present was nested inside `@media (min-width: 641px)`, causing all 5 to stack at `390×844`; additionally, `@media (max-width: 640px)` spans `.aw-bottom-left` below `.aw-bottom-right` without accounting for `.aw-bottom-left`'s height in `.aw-panel.aw-p-perf-hud`'s `max-height`, allowing `perf-hud` to spill into `.aw-p-telemetry-notice`.
   - **Fix:** Moved the `#5006` suppression rule outside `@media (min-width: 641px)`, added `--aw-rh-narrow-bl` to `.aw-panel.aw-p-perf-hud`'s `calc(...)`, and set `--aw-rh-narrow-bl: 120px` inside `@media (max-width: 640px)` on `.aw-ui:not(:has(.aw-menu-btn)):has(.aw-bottom-left > :not([hidden]):not(:empty))`.

## Measurements

- **Live bare `/` Share buttons (Chromium, WebGPU):**
  - `Photo`: completed in `763 ms`, `disabled: false`, `ariaBusy: null`, toast `"Screenshot saved & link copied"`, PNG `arcward-kalras-salfol-09-07.png`, `0` `pageErrors`.
  - `Live`: completed with `disabled: false`, `ariaPressed: "true"`, toast `"Live /w/ link copied"`, path `"/w/hertelzul-rulban/fis-be/130.322,0"`.
- **Live Fly + Craft mode (`h = 3.2 km`) at `1440×900` and `1280×720`:**
  - `.aw-p-perf-hud` `Copy JSON`, `High`, and `Low` buttons all returned `hitMatches: true`, `clicked: true` with toast confirmation.
- **Live narrow `390×844` bare `/` probe (`probe-diag-2.mjs`):**
  - Suppressed panels (`a11y-settings`, `gear`, `script-decoder`, `transit-ride`, `universe-chart`): `0` rendered.
  - `perf-hud`: `x=195, y=210, w=187, h=92` (`bottom=302`), leaving a `198 px` gap above `telemetry-notice` (`x=8, y=500, w=374, h=228`).
- **UI Chromium suite (`packages/ui`):** `src/panels/share/panel.browser.test.ts` (`7`), `src/layout-overlap.browser.test.ts` (`14`), `src/mobile-layout.browser.test.ts` (`22`), `src/mount.browser.test.ts` (`26`) — **69/69 passed**.
- **Full repo check (`TURBO_FORCE=true pnpm check --strict`):** run on final commit SHA before marking PR #5242 ready (recorded in PR #5242 check comment).
