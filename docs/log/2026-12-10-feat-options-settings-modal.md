# 2026-12-10 — Bare-`/` `⚙` Options & Settings Modal (`feat-options-settings-modal`)

**Agent:** `[antigravity gemini-4-neon]` (`markings-ui` swarm worker)
**Branch:** `antigravity/feat-options-settings-modal`

## Summary

Implemented Paul's `#5323` Item #4 (Bare-`/` `⚙` Options & Settings Modal) inside `packages/ui/src/panels/options/`:

1. **Always-available `⚙ Options` pill (`area: 'top-right'`, `order: 2`):**
   - Auto-discovered by `discoverPanels()`, sitting cleanly below `Share | Saved` (`order: 0`) and `? Help` (`order: 1`) with `0 px` overlap at `1440×900` and folded automatically into `.aw-sheet` on phones.
   - Opens on click, guarded `,` (`Comma`) hotkey (`shouldHandleOptionsHotkey`), or `arcward:options-open` event; closes cleanly on Escape (`OPTIONS_NO_ACTIVE_DOC` isolated), Close button, or backdrop click while restoring focus.
   - Closed `<dialog class="aw-opt-dialog" hidden>` preserves 100% keyboard Tab-reachability in `mount.browser.test.ts`.
2. **Live-wired Graphics, Audio, Controls & Quick Launchers:**
   - **Graphics & Display:** Render Quality (`High`/`Low`, live `api.getQualityInfo` / `api.subscribeQuality` / `api.setQuality`), UI Scale (`85%`–`150%`), Reduced Motion (`api.setCraftReducedMotion` + root token), High Contrast, and Diagnostics Telemetry (`api.setTelemetryConsent` when available).
   - **Audio:** Mute All Audio, Master Volume, Effects Volume, Mono Audio — wired directly to live `window.__arcwardAudioDirector` (`director.setMasterVolume`, `director.setCategoryGain`, `director.setMono`, `setMuted`) and `arcward:a11y-settings-change` + `arcward.a11y.v1` + `arcward.options.v1`.
   - **Controls & Flight:** Walk/Fly mode (`api.setMode`), Look Sensitivity (`0.50x`–`2.00x`), Invert Look Y (`data-aw-look-sensitivity` / `data-aw-invert-y` + `arcward:options-change`), Hold-to-Toggle sprint/survey, and One-Handed Keyboard Layout (`Standard`/`Left`/`Right`).
   - **Quick Launch:** 1-click triggers for Help (`arcward:open-help`), Flying Craft, Autopilot, Dig, Draw, Build, and World Lab (invokes live in-page launchers first, falling back cleanly to `api.navigate` preserving `/r/<ring>`).
3. **Hygiene & Accessibility:**
   - Pure DOM (`h()` only, zero `innerHTML`), zero `!important`, full 4-selector Clean View, all 6 `#3053`/`#3088` progressive `max-height` tiers, ref-counted `<style id="aw-options-panel-style">`, `@media (prefers-reduced-motion: reduce)`, and complete `@media (forced-colors: active)`.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `biome check packages/ui/src/panels/options packages/ui/src/index.ts`: **0 issues**
- `tsc -p packages/ui/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `@arcward/ui` Node `src/panels/options/panel.test.ts`: **4/4 PASS**
- `@arcward/web` Node `src/skeleton/bundle-diet.test.ts`: **3/3 PASS**
- `@arcward/ui` real Chromium `src/panels/options/panel.browser.test.ts` + `src/mount.browser.test.ts`: **2/2 files, 24/24 PASS**
- `./node_modules/.bin/vite build apps/web`: **PASS**
