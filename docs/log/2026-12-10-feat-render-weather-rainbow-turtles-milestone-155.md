# 2026-12-10 — Weather, Sky Rainbow & Lagoon Turtles Render Passes Hardening (Milestone #155)

**Tool / Model:** Antigravity (`gemini-4-neon`, swarm worker `bank-lip`)  
**Branch:** `antigravity/feat-render-weather-rainbow-turtles-milestone-155`

## What changed

Hardened three atmospheric & shallow-lagoon render passes inside `packages/render/src/`:

1. **`packages/render/src/weather/` (`weather.wgsl`, `model.ts`, `pass.ts`, `pass.test.ts`, `weather.test.ts`):**
   - Removed bare `normalize(...)` in `weather.wgsl` via Metal-3 ordered finite `wxSafeNorm3` (`inverseSqrt`), added `wxSafeF16Vec3` pre-`f16` sanitization, upgraded `clampWeatherHdr` to ordered finite `f32` hue-preserving clamping (`WEATHER_HDR_CAP_F32 / max(peak, 1e-6)`), and guarded final alpha finiteness.
   - Exported overflow-safe `wrapWeatherAbsS` (`TILE_BASE_M`, exact at `ts0 = 5 * 2 ** 1018`, `-0 -> 0`), hardened `weatherSeedUnit` (`bigint | number | undefined`), and guarded nullish `ring.atmosphere?.density`, `ring.atmosphere?.haze`, `ring.gravityG`, and `ring.star?.colorRGB`.
   - Replaced bare `GPUShaderStage` / `GPUBufferUsage` globals with numeric WebGPU bitflags so `WeatherPass` runs cleanly in Node without DOM/WebGPU polyfills; added `#initToken`-guarded `shader-f16 -> f32` compile fallback + post-`createBuffer` abort/rollback guards and zero-alloc bit-exact `Uint32Array` uniform upload dedup (`lastUploadedBytes === 0` on steady/reduced-motion frames).
2. **`packages/render/src/sky-rainbow/` (`sky-rainbow.wgsl`, `model.ts`, `pass.ts`, `pass.test.ts`):**
   - Replaced per-channel `min(...)` with Metal-3 ordered finite hue-preserving `clampSkyRainbowHdr` (`safeCap / max(peak, 1e-6)`), added `srSafeF16` / `srSafeF16Vec3` pre-`f16` sanitization, and added ordered upper finiteness check on `len2` in `fs`.
   - Exported overflow-safe `wrapSkyRainbowAbsS`, normalized trimmed lowercase `'wrecked'`, replaced negative-unsafe `safeTime % 3600` with `floorMod(safeTime, 3600)`, and guarded `view.u`.
   - Exported `SKY_RAINBOW_SHADER_F16_WGSL`, added `usingF16` alias getter, `#initToken`-guarded `shader-f16 -> f32` compile fallback, relaxed standalone `colorView`/`encoder` checks when coalescing into `sharedColorPass`, and added zero-alloc bit-exact `Uint32Array` uniform upload dedup (`lastUploadedBytes === 0` steady state).
3. **`packages/render/src/lagoon-turtles/` (`lagoon-turtles.wgsl`, `placement.ts`, `pass.ts`, `pass.test.ts`):**
   - Replaced all three bare `normalize(...)` calls in `vsMain` via Metal-3 ordered finite `ltSafeNorm3` (`inverseSqrt`, preserving `dot(rawRight, rawRight) >= 1e-6`), switched offscreen VS culls to `vec4<f32>(2.0, 2.0, 0.0, 1.0)` with ordered clip-pos finiteness guard, added `ltSafeF16` / `ltSafeF16Vec3`, and replaced `f16` HDR clamping with ordered finite `f32` hue-preserving `clampLagoonTurtlesHdr`.
   - Exported overflow-safe `wrapLagoonTurtlesAbsS` and `lagoonTurtlesOneillBandPairCount`, replaced array-allocating `ringCacheKey` with a template key using normalized band pair counts, normalized trimmed lowercase `'wrecked'` & generator IDs, and added non-finite guards.
   - Exported `LAGOON_TURTLES_SHADER_F16_WGSL`, added `usingF16` alias getter, `#initToken`-guarded `shader-f16 -> f32` compile fallback + post-`createBuffer` abort/rollback guards, unwrapped `safeTimeS` to `lightAtInto` with `floorMod(safeTimeS, 3600)` animation time, and zero-alloc bit-exact `Uint32Array` upload dedup (`stats.lastUploadedBytes === 0` steady state).

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/{weather,sky-rainbow,lagoon-turtles}/`: **15 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/weather/ src/sky-rainbow/ src/lagoon-turtles/ src/frame/passes.test.ts`): **6/6 files, 28/28 PASS (`1.27 s`)**
  - `weather` CPU model+pack: **`410 ns/frame`** (budget `<= 2,000 ns`)
  - `lagoon-turtles` warm CPU pack: **`0.0565 ms`** (budget `< 0.15 ms`)
- **Real Apple Metal 3 WebGPU** (`vitest run --project chromium-isolated src/weather/pass.browser.test.ts src/sky-rainbow/pass.browser.test.ts src/lagoon-turtles/pass.browser.test.ts`): **3/3 files, 8/8 PASS (`2.54 s`)**, `0` GPU validation errors
  - `weather`: `f16=true`, `sw=false`, `frozenDiff=0`, `frame best=0.065 ms`
  - `sky-rainbow` `1080p high`: `warm CPU=0.035 ms`, `f16=true`, `sw=false`
  - `lagoon-turtles` `1080p high` (`f16=true`, `sw=false`, `drawn=64`, `calls=1`): `p50=0.1120 ms`, `p95=0.1126 ms`
- `pnpm --filter @arcward/web build`: **PASS (`2,186` modules, `1.16 s`)**
