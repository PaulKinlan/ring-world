# 2026-12-09 — `fix(web/weather)`: reduced-motion GPU flash gating & #5106 CSS/teardown cleanup (#2408)

- **Agent:** `[antigravity hydrogen-l-tf-high]` (`player-controller` swarm worker)
- **Branch:** `antigravity/fix-2408-weather-reduced-motion-and-5106` (from `origin/main` `d226aa4c`)
- **Closes:** `#2408` (follow-up to `#2363`)

## What was fixed
1. **WCAG `prefers-reduced-motion: reduce` + WCAG flash-cooldown gating (`apps/web/src/weather/boot.ts`):**
   - `triggerVisualSkyFlash(...)` now checks `isReducedMotion()` upfront before updating `lastVisualFlashMs` or adding `.aw-weather-strike-pulse`, so reduced-motion users do not receive border pulse animations or flash overlay pulses.
   - `triggerThunder(...)` evaluates `visualSuppressed = triggerVisualSkyFlash(...)` before calling `renderSender?.triggerFlash?.(...)`, gating the HDR GPU `WeatherPass` sky pulse so both `prefers-reduced-motion: reduce` and the `1200 ms` WCAG cooldown window suppress GPU lightning flashes cleanly.
   - `triggerThunder(...)` rejects `NaN` `atmosphere.density` (`!Number.isFinite(rawDensity) || rawDensity <= 0.005`) and normalizes `-0` via `normZero` in both `boot.ts` and `render-bridge.ts`.
2. **#5106 CSS `!important` removal, `<style>` teardown refcounting, & hotkey hardening (`apps/web/src/weather/boot.ts`):**
   - Removed all three `!important` declarations from `ensureStyle(doc)` using scoped selectors (`html.aw-clean .aw-weather-pill`, `.aw-clean .aw-weather-pill.aw-weather-hosted`, `html.aw-clean .aw-weather-flash`, `@media (prefers-reduced-motion: reduce) { .aw-weather-flash, .aw-weather-flash.aw-weather-flash-on { display: none; opacity: 0; transition: none; } }`).
   - Added explicit `left: auto; bottom: auto;` on `.aw-weather-pill` and `pill.dataset.panel = 'weather'`.
   - Refcounted `<style id="aw-weather-hud-style">` via `styleRefCounts` `WeakMap` and removed the `<style>` tag in `stop()` when the last mounted instance tears down.
   - Hardened `shouldIgnoreWeatherHotkey` with `e.isComposing || e.keyCode === 229`, Shadow DOM `e.composedPath()` inside `try/catch`, `[aria-modal="true"]:not([hidden])`, and `try/catch` around `doc.querySelector`.
3. **Tests (`apps/web/src/weather/boot.test.ts`):**
   - Added unit assertions verifying `0` `!important` in injected CSS, `prefers-reduced-motion` GPU flash + border pulse suppression, `<style id="aw-weather-hud-style">` removal on `stop()`, `[aria-modal="true"]` / `isComposing` / `keyCode === 229` / throwing `composedPath()` hotkey guards, `NaN` atmosphere density rejection, and `-0` normalization.

## Verification
- Ran `npx biome check --write apps/web/src/weather docs/log/2026-12-09-fix-2408-weather-reduced-motion-and-5106.md`
- Ran `pnpm --filter @arcward/web typecheck`
- Ran `pnpm --filter @arcward/web exec vitest run --project node src/weather/`
- Ran `node tools/check/src/cli.ts`
