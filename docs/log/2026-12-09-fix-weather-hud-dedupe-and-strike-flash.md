# 2026-12-09 — Fix duplicate Weather HUDs (`?flags=weather,weather-precip`) and clear-sky Distant Strike flash

- **Agent:** Antigravity (Gemini 4 Neon), swarm worker `bank-lip`
- **Branch:** `antigravity/fix-weather-hud-dedupe-and-strike-flash`
- **Refs:** `#1369`, `#1660`, `#1827` (live Metal 3 visual QA defect #3 from 500-PR sweep)

## Problem

Live visual QA on `/r/kulnon-berosrus?flags=weather,weather-precip` surfaced two UX/visual bugs:

1. **Duplicate, conflicting Weather HUDs:** Enabling both `?flags=weather` (`apps/web/src/weather/boot.ts`) and `?flags=weather-precip` (`apps/web/src/weather/hud.ts` -> `@arcward/ui`'s `ui-weather-hud`) mounted two competing weather cards in opposite corners showing conflicting telemetry (e.g. bottom-left `Fair Sky · Vis 50.0 km · 11°C` clamped at 50 km vs. bottom-right `WEATHER · vis 101.4 km · 10.8 °C`).
2. **Silent/invisible `Trigger Distant Strike` in clear sky:** Clicking `Trigger Distant Strike` only called `audioHandle.scheduleThunder(...)`, producing no GPU sky flash, no visual flash response, and no immediate caption feedback in clear/fair sky (or when audio output was disabled/unavailable).

## Changes (strictly inside `apps/web/src/weather/`)

1. **`apps/web/src/weather/hud.ts`:**
   - Exported `hasWeatherFlag(app)` and added `dedupeWithWeatherFlag?: boolean` (default `true`) to `AttachSynopticWeatherHudOptions`.
   - When both `?flags=weather` and `?flags=weather-precip` are active, `attachSynopticWeatherHud` suppresses the duplicate bottom-left `ui-weather-hud` panel (`active: false, visible: false`, preserved across late `WEATHER_PRECIP_HUD_READY_EVENT` replays). Standalone `?flags=weather-precip` behavior is unchanged.
2. **`apps/web/src/weather/render-bridge.ts`:**
   - Added additive `{ type: 'triggerFlash', ringKey, intensity }` port payload and `WeatherRenderSender.triggerFlash(ringKey, intensity)` + optional `WeatherPassTaker.setDebugOverride(...)`.
   - Drives a WCAG 2.2 SC 2.3.1-bounded (`<= 0.18` peak, `>= 1,200 ms` rate-limited -> `<= 0.83 Hz << 3 Hz`) smooth single-peaked GPU sky lightning pulse in `WeatherPass` (works even in clear/fair sky!) that decays back to `null` over `320 ms` and cancels cleanly on `clear`, ring switch, or pass re-init.
3. **`apps/web/src/weather/boot.ts`:**
   - Unified synoptic barometer & forecast telemetry (`Fair Sky` / severity-colored badge, `Barometer` hPa + trend arrow, wind cardinal + unclamped visibility, `Scan Front` button) directly into the single bottom-right `.aw-weather-pill` card from one shared `weatherInto` sample (zero conflicting numbers).
   - Wired `triggerThunder()` to fire: (a) GPU render-worker `triggerFlash`, (b) a WCAG 2.2 SC 2.3.1-safe (`>= 1,200 ms` rate-limited, `prefers-reduced-motion` and `.aw-clean` safe) upper-sky radial flash overlay `.aw-weather-flash` positioned toward the strike `pan`, (c) immediate caption feedback (`Lightning flash (dir, dist km) · thunder in X.X s`) + `arcward:weather-flash` event, (d) audio thunder scheduling + fallback caption timer when audio is unavailable, and (e) vacuum-ring rejection (`density <= 0.005`).
4. **Tests (`apps/web/src/weather/{boot,hud,render-bridge}.test.ts`):**
   - Added unit tests covering HUD deduplication (including late `READY` replay and explicit opt-out), unified barometer fields, clear-sky GPU `triggerFlash` envelope + rate-limit + cancellation, main-thread visual overlay + `prefers-reduced-motion` + vacuum rejection + teardown cleanup.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (all 13 workspace architecture/determinism/no-innerHTML checks)
- `pnpm exec biome check apps/web/src/weather/`: **PASS** (6 files, 0 issues)
- `pnpm --filter @arcward/web exec tsc --noEmit`: **PASS** (0 errors)
- `pnpm --filter @arcward/web exec vitest run --project node src/weather/ src/flags/weather.test.ts src/flags/weather-precip.test.ts`: **5/5 files, 21/21 tests PASS** (`boot` poll `4.3 us/poll`, `hud` poll `0.00445 ms/poll` vs `0.50 ms` budget)
- `pnpm --filter @arcward/web build`: **PASS** (`763 ms`)
