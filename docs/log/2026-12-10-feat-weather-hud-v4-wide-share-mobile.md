# 2026-12-10 — Weather HUD v4: Wide Bare-`/` Top-Right Stack Clearance, Mobile 390×844 Clamp, Prototype-Safe 26/26 Check & NaN Option B Fix

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-weather-hud-v4-wide-share-mobile`
- **Scope (`apps/web/src/weather/**` + fresh log):**
  - `apps/web/src/weather/profiles.ts`:
    - Fixed real top-right collision where standalone `.aw-weather-pill` (`top: 88px; right: 16px`) overlapped the bare-`/` top-right stack (`.aw-p-help` `? Help`, `.aw-p-options` `⚙ Options`, `.aw-p-tool-dock` `Tools`) by adding `:where(body:has(...))` downward clearance rules (`top: 148px` / `196px` / `204px`) + `box-sizing: border-box` + `max-width: min(296px, calc(100vw - 24px))` (zero `!important`).
    - Added post-base `@media (max-width: 600px)` mobile clamp (`left: 12px; right: 12px; top: 64px; width: calc(100vw - 24px); max-height: calc(100dvh - 140px); overflow-y: auto;`) with `min-height: 32px` on `.aw-weather-btn`.
    - Exported `Object.hasOwn`-safe `hasCuratedWeatherGenerator(id)` covering all `26/26` live generators (immune to `toString`/`constructor`/`__proto__`), and hardened `resolveOptionBPairCountSafe` so explicit finite `bands < 2` (Option A `bands: 1`) stays `0` while non-finite/omitted `bands` (`undefined`/`NaN`) on `ends === 'caps'` + `oneill-banded-v1` defaults cleanly to `3` pairs (`3L+3W`).
  - `apps/web/src/weather/profiles.test.ts` & `apps/web/src/weather/weather-hud.browser.test.ts`:
    - Added Node tests pinning `26/26` live generators via `hasCuratedWeatherGenerator`, prototype safety, `NaN`/Option A band parity, and wide-Share/mobile CSS.
    - Upgraded Chromium test to verify `0 px` overlap against wide `340px` Share + `? Help` + `⚙ Options` + `Tools` + Compass at `1440×900` AND `390×844` mobile on-screen clamp (`>= 32px` tap targets, zero horizontal overflow).

## Verification
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/biome check apps/web/src/weather`: 0 issues
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `@arcward/web` Node Vitest (`src/weather/` + `src/skeleton/bundle-diet.test.ts`): PASS
- `@arcward/web` real Chromium (`--project chromium-isolated src/weather/weather-hud.browser.test.ts`): PASS
- `./node_modules/.bin/vite build apps/web`: PASS
