# 2026-12-09 — Ringworld Shadow-Square Eclipse Solar Corona Helmet-Streamers & Diamond-Ring Chromosphere (`?flags=solar-corona`)

- **Tool & model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`
- **Branch:** `antigravity/feat-render-solar-corona`
- **Pass order:** `PASS_ORDER.clouds + 64` (`374`, strictly after `glacier-calving` `373` and well before `PASS_ORDER.resolve` `800`)
- **Files added (`6` brand-new files; zero edits to `packages/core`, `sky/`, `shadow-squares/`, `sun-pillars/`, or `pnpm-lock.yaml`):**
  - `packages/render/src/solar-corona/model.ts`
  - `packages/render/src/solar-corona/solar-corona.wgsl`
  - `packages/render/src/solar-corona/pass.ts`
  - `packages/render/src/solar-corona/pass.test.ts`
  - `packages/render/src/solar-corona/pass.browser.test.ts`
  - `docs/log/2026-12-09-feat-render-solar-corona.md`

## What Was Built

1. **Physical Eclipse Corona & Diamond-Ring Model (`model.ts`):**
   - Auto-discovered behind `?flags=solar-corona` at unused `SOLAR_CORONA_PASS_ORDER = PASS_ORDER.clouds + 64` (`374`).
   - Active on **BOTH atmospheric AND airless vacuum open rings** whenever a shadow square eclipses the star (`sunVisible <= 0.38 && sunElevRad > 0.02`), with subtle vacuum clarity enhancement.
   - Computes totality corona intensity (`sunVisible -> 0`), grazing 2nd/3rd-contact diamond-ring chromosphere intensity (peaking near `sunVisible ≈ 0.12`), orthonormal solar magnetic equatorial/polar axes with deterministic per-seed tilt, exact left-handed Arcward camera basis matching `frame/camera.ts`, and tight projected NDC quad bounds covering `~14°` around the eclipsed star so `>85–90%` of off-sun pixels are never rasterized.
   - Strict `0`-draw / `0`-`writeBuffer` skips on `disabled`, `zero-viewport`, closed O'Neill `cylinder` (`ends === 'caps'`), `wrecked`, `night` (`sunElevRad <= 0.02`), `un-eclipsed` (`sunVisible > 0.38`), and `away-from-sun` frustum cull.
   - WCAG-calm HDR cap (`<= 0.45`) and exact `0`-byte `reducedMotion` freeze (`animTimeS === 0`).

2. **Tight-Quad Depth-Gated Shader & Coalesced Pass (`solar-corona.wgsl`, `pass.ts`):**
   - Single tight projected quad draw (`draw(6)`), automatic `shader-f16` (`scf16`/`scvec3`) + `f32` fallback, fast horizon & angular early-out (`cosAng < 0.9681`) **BEFORE** `textureLoad(depthTex)`, strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6 -> 0` zero terrain bleed).
   - Pure algebraic inner K-corona halo, sweeping equatorial helmet-streamers (`8–10 R_sun`), delicate polar magnetic plumes, ruby-rose inner chromospheric rim, and grazing-contact warm gold-white diamond-ring bead + subtle 4-way diffraction spikes (zero `pow()`, zero `atan2`/`asin`, zero fragment derivatives, all `smoothstep(lo < hi)`).
   - Coalesces cleanly into BOTH `depthless` AND `hasReadOnlyDepth` `ctx.sharedColorPass` via `createSharedColorPipelines`/`resolveSharedColorPipeline` with HiFi-TAA dynres-safe `applySharedColorViewport`, standalone color-only fallback on writable depth, stale `#initToken` cancellation, and idempotent `destroy()`.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS (`16/16` incl. `wgsl`, `layers`, `exports`, `perf-now`, `test-hygiene`)**
- `biome check packages/render/src/solar-corona/`: **PASS (`4` files, `0` issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/render` Node Vitest (`src/solar-corona/pass.test.ts`, `src/frame/passes.test.ts`): **PASS (`2/2` files, `7/7` tests)**
  - CPU `packSolarCoronaUniformsInto`: **`0.0226 ms/frame`** (zero per-frame heap allocations)
- `@arcward/render` Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/solar-corona/pass.browser.test.ts`): **PASS (`1/1` file, `2/2` tests, `229 ms`, `0` GPU validation errors)**
  - Verified pearly-ivory totality helmet-streamers on BOTH atmospheric and airless vacuum rings (`density = 0`), grazing-contact diamond-ring chromosphere (`sunVisible = 0.12`), `lastCoalesced === true`, exact `0`-px `reducedMotion` freeze (`+40 s`), `0`-draw/`0`-px skips (`un-eclipsed`, `night`, `cylinder`), exact `0`-px terrain occlusion bleed (`depth = 0.25`), and **`1080p high` warm frame encode: `normalised = 0.105 ms` (`f16=true`, `software=false`, `isSoftwareWebGpuAdapter`-guarded)**.
