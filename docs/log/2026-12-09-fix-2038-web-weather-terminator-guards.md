# 2026-12-09 — Harden `web/weather-terminator` poll/clock, overflow, climate fallback & teardown guards (#2038)

- **Agent:** `antigravity gemini-4-neon` (`@water-border`)
- **Issue:** `#2038`
- **Branch:** `antigravity/fix-2038-web-weather-terminator-guards`

## What changed

1. **`apps/web/src/weather-terminator/boot.ts`**
   - Sanitized `opts.pollMs`: preserved `0` (disables automatic `setInterval` for unit tests), defaulted `NaN`/`Infinity`/negative to `DEFAULT_POLL_MS = 250`, and clamped positive finite values into `[20, 60_000]`.
   - Added `safeNowMs()` and `hasCaptionMs` tracking with backward clock jump handling (`elapsed < 0 || elapsed >= CAPTION_COOLDOWN_MS`), plus `hasCaptionMs = false` reset on `offRing`, so non-finite/throwing/backward clocks or departing rings never stall or break caption cooldowns.
   - Sanitized `gustS`/`gustU`/`mistDensity`/`dewGlint`/`audioGustLevel`/`gustMps`/`nowMs` inside `computeTerminatorCaptionCue()` and guarded nullish `sample`.
   - Added `safeAbsSM()` component-wise wrapping for extreme finite `pos.ts0` (`1e308`), switched refresh distance to overflow-safe `Math.hypot(ds, du)`, guarded nullish `live.look` and nullish `next` in `offRing`, wrapped `climateProvider()`/`climateInto()` in `try/catch` with temperate default fallback, and isolated every `stop()` teardown step (`clearInterval`, `offView`, `offRepairs`, `offRing`) via `safeCall()`.
2. **`apps/web/src/weather-terminator/boot.test.ts`**
   - Added deterministic unit regression tests covering `NaN`/`Infinity` caption inputs, `pollMs = Infinity`, extreme `ts0 = 1e308`, null `look`, throwing `climateProvider`, backward & throwing `nowMs`, nullish `onRingChange`, ring-switch cooldown reset, and throwing `stop()` disposer isolation.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/web typecheck`: PASS (`tsc --noEmit` browser + node).
- `pnpm --filter @arcward/web exec biome check src/weather-terminator`: PASS (`2` files, `0` errors, `0` warnings).
- `pnpm --filter @arcward/web exec vitest run --project node src/weather-terminator/boot.test.ts src/flags/terminator-weather.test.ts`: **2/2 files, 4/4 tests PASS**.
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/terminator-weather.browser.test.ts`: **1/1 file, 1/1 test PASS** (`15 ms`).
