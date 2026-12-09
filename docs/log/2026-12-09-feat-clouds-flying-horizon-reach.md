# 2026-12-09 — Altitude-Adaptive Flying Cloud Horizon Reach (`packages/render/src/clouds/`)

- **Agent:** Antigravity (Gemini 4 Neon), swarm worker `bank-lip`
- **Branch:** `antigravity/feat-clouds-flying-horizon-reach`
- **Context:** Flying Draw Distance Strike Team Track C (`#2997`, responding to Paul's flying draw-distance screenshot feedback `#2983`)

## Root Cause

`CloudsPass` previously hardcoded `CLOUD_MAX_DISTANCE_M = 70_000 m` with density fading from `33.6 km` (`0.48 * 70 km`) to `67.2 km` (`0.96 * 70 km`) at all altitudes. When flying above terrain (`100–1,500 m` AGL), clouds started dissolving at `33.6 km` and vanished completely by `67.2 km`, leaving a stark empty strip above the Ringworld horizon.

## Changes (strictly inside `packages/render/src/clouds/`)

1. **`packages/render/src/clouds/model.ts`:**
   - Added `cloudHorizonRange(camHM, ringRadiusM, baseWeatherExtentM)` + constants (`CLOUD_FLY_ALT_START_M = 20`, `CLOUD_FLY_ALT_FULL_M = 1_500`, `CLOUD_FLY_MAX_DISTANCE_M = 150_000`, `CLOUD_WEATHER_EXTENT_STEP_M = 32_000`).
   - Strictly invariant (`maxDistM = 70 km`, `fadeStartM = 33.6 km`, `fadeEndM = 67.2 km`, `horizonDissolve = 0`, `weatherExtentM = 160 km`) for eye-level/walking views (`camHM <= 20 m`) -> zero golden diff.
   - Smoothly expands `maxDistM` from `70 km -> 150 km` (`2.14×`, capped at `max(70 km, min(150 km, 0.12 * R))` to keep parabolic shell height `< 0.15 m` accurate on all ring classes), shifts the fade window to `[0.56 * maxDistM, 0.98 * maxDistM]`, applies a smooth premultiplied horizon aerial dissolve (`horizonDissolve <= 0.42`), and quantizes the 2D weather extent in `32 km` steps (`>= 2.1 * maxDistM`) so smooth climbs re-bake the weather map only 3–4 times across `0–1,500 m`.
2. **`packages/render/src/clouds/noise.ts` & `shadowmap.ts`:**
   - Added optional `weatherExtentM` to `WeatherUpdateInput` and tracked `CloudNoise.activeWeatherExtentM` (dirty-checked in `updateWeather()`), wired into `CloudShadowMap` (`1 / activeWeatherExtentM`) so weather and cloud shadows remain 100% world-locked with zero border clamping out to `150 km`.
3. **`packages/render/src/clouds/pass.ts`:**
   - Extended `CloudPassUniforms` to 256 bytes (`range: vec4<f32>` = `maxDistM, fadeStartM, fadeEndM, horizonDissolve`) and updated `CLOUD_MARCH_WGSL`, `CLOUD_REPROJECT_WGSL`, and `CLOUD_COMPOSITE_WGSL` to use `cu.range` while keeping `CLOUD_STEPS` (`32` on `high`) completely unchanged so GPU cost stays inside `< 0.45 ms`.
4. **Tests (`model.test.ts`, `lifecycle.test.ts`, `pass.browser.test.ts`):**
   - Pinned eye-level invariance, flying expansion, ringlet parabolic cap, non-finite guards, and live WebGPU verification.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm exec biome check packages/render/src/clouds/`: PASS
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/clouds/`: PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/clouds/`: PASS
