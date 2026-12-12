# 2026-12-12 — Volumetric Froxel Cloud-Shadow Coupling & Temporal Ping-Pong (`#5376`, Prototype #3B)

## Context & Goal

Prototype #3B (`docs/reviews/2026-12-12-nextgen-webgpu-rendering-research.md`, Technique 7; `Refs #5376, Refs #5374`) upgrades `AtmosphereHifiPass` froxel aerial perspective from static unjittered `32x16` froxel tables to opt-in temporally stabilized `64x36x32` volumetric froxels (`buildFroxelVolumetric`) with real cloud-shadow sunbeam modulation (`cloudShadowTex`) and zero-streak ping-pong temporal reprojection, while preserving bit-exact `0`-diff baseline behavior when disabled.

## Implementation

- **Pure math & WGSL uniform contract ([froxel-math.ts](file:///packages/render/src/atmosphere-hifi/froxel-math.ts)):**
  - `FROXEL_VOLUMETRIC_UNIFORMS_WGSL` (`128 B` uniform struct: `cloudMatrix`, `params0` cloud-mode/edge-fade/blend/jitter, `params1` shaft-strength/valley-mist/reset, `camDelta` + `prevMaxDistM`, `prevDims` + `frameIndex`).
  - `haltonFroxelJitter` (`[0.1, 0.9]` golden-ratio low-discrepancy sub-slice phase), `computeFroxelCamDeltaM` (ring seam wrap-safe delta), `computeFroxelTemporalStep` (`>= 80 m` teleport or `>= 0.55 rad` rapid-turn cut resets + velocity attenuation), `reprojectFroxelPointCpu`, `evalCloudShadowCpu`, `packFroxelVolumetricUniforms`, and lazy WebGPU layout/fallback helpers.
- **Temporal & cloud-shadow manager ([froxel-temporal.ts](file:///packages/render/src/atmosphere-hifi/froxel-temporal.ts)):**
  - Keeps default (`volumetrics: false`, unbound `cloudShadow`) on `#baseLayout` (`@binding(0..5)`) with `0` extra GPU buffers/textures/pipelines compiled during default `init()`.
  - Lazily allocates `#volLayout`, `#volPipeLayout`, `#volFroxelPipe`, `128 B` uniform buffer, `1x1` white `1.0` cloud-shadow fallback texture, `1x1x1` zero-radiance history fallback, and ping-pong `rgba16float` 3D textures (`64x36x32`) with atomic resize error handling and dual cached ping-pong bind groups (`0` per-frame allocations in steady state).
- **Volumetric WGSL shader ([froxel.wgsl](file:///packages/render/src/atmosphere-hifi/froxel.wgsl)):**
  - Preserves `buildFroxel` (`@binding(0..5)` static reachability intact) sharing `hifiPrepareFroxelRay` and `hifiIntegrateFroxelSlice`.
  - Adds `buildFroxelVolumetric` (`@binding(6..8)`): supports custom `vcfg.cloudMatrix` or `frame.cloudShadow` (`params0.x == 2`), smooth boundary fade (`froxelSampleCloudShadow`), Halton sub-slice jittered density/valley-mist integration, and `frame.prevViewProj` + `vcfg.camDelta` out-of-frustum-clamped history reprojection (`froxelReprojectHistory`).
- **Pass & apply integration ([pass.ts](file:///packages/render/src/atmosphere-hifi/pass.ts), [apply-pass.ts](file:///packages/render/src/atmosphere-hifi/apply-pass.ts), [tiers.ts](file:///packages/render/src/atmosphere-hifi/tiers.ts), [index.ts](file:///packages/render/src/atmosphere-hifi/index.ts)):**
  - Exposes `volumetricsEnabled`, `setVolumetricsEnabled`, `setCloudShadow`, `resetFroxelHistory`, additive `stats` (`froxelW`, `froxelH`, `froxelHistoryResets`, `volumetricsEnabled`), and dual ping-pong bind-group caching in `AtmosphereHifiApplyPass`.

## Files Touched

- `packages/render/src/atmosphere-hifi/froxel-math.ts` (new)
- `packages/render/src/atmosphere-hifi/froxel-temporal.ts` (new)
- `packages/render/src/atmosphere-hifi/froxel-temporal.test.ts` (new)
- `packages/render/src/atmosphere-hifi/froxel-volumetrics.browser.test.ts` (new)
- `packages/render/src/atmosphere-hifi/froxel.wgsl`
- `packages/render/src/atmosphere-hifi/pass.ts`
- `packages/render/src/atmosphere-hifi/apply-pass.ts`
- `packages/render/src/atmosphere-hifi/tiers.ts`
- `packages/render/src/atmosphere-hifi/index.ts`
- `docs/log/2026-12-12-feat-5376-froxel-volumetrics.md` (this log)

## Off-GPU Verification (Before Chromium Slot)

- Pure-Node unit tests: `pnpm --filter @arcward/render exec vitest run --project node src/atmosphere-hifi/` -> `8/8` test files, `43/43` tests passed in `816 ms`.
- Strict off-GPU check (`92e139637`): `TURBO_FORCE=true pnpm check --strict --browser=none` -> `pnpm check passed on 92e139637 in 24 s` (`21/21` repo checks `2.8 s`; `7/7` uncached Turbo tasks `20.5 s` — `@arcward/render:test:node` `334/334` `2410/2410`, `@arcward/web:test:node` `378/378` `2320/2320`, `bundle-budget: passed`).

## Metal 3 WebGPU Measurements (`[chromium-slot]`)

- **AtmosphereHifi WebGPU + Metal 3 (`pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/atmosphere-hifi/`):** `2/2` test files (`12/12` tests) passed in `2.30 s`:
  - `froxel-volumetrics.browser.test.ts` (`3/3` in `265 ms`):
    - `volumetrics: false` disabled bypass matches baseline bit-for-bit (`maxDiff === 0`, `froxelW === 32, froxelH === 16`, `0` validation errors).
    - Bound dark `cloudShadowView` dims foreground volumetric scatter cleanly vs `1x1` `1.0` clear sky (`delta > 0.02`), and simultaneous clear-sky toggle + camera teleport/cut (`> 80 m` & `90 deg` yaw) increments `froxelHistoryResets >= 2` with zero dark ghost streak (`postCutLuma > shadowLuma + 0.85 * (clearLuma - shadowLuma)`).
    - **Apple Metal 3 `GPUQuerySet` (`timestamp-query`) `1920x1080` median (`12` post-warmup samples):** `froxel(64x36x32)` (`gpu.atmoHifi` `buildFroxelVolumetric` + cloud shadow + temporal ping-pong) = **`0.1624 ms`** (`< 0.25 ms` budget), `apply` = `0.4016 ms`, combined = `0.5612 ms`, `0` GPU validation errors.
  - `pass.browser.test.ts` (`9/9` in `626 ms`): all legacy high-fidelity sky/horizon/froxel checks & `atmo-hifi-seam-128x72.json` (`0.02%` pixel diff) passed cleanly.
- **Visual Parity (`pnpm --filter @arcward/tool-bench test:browser`):** **`17/17` passed** in `15.75 s` (`ref-from-the-ridge 0.00%`, `ref-first-light 0.00%`, `ref-high-day 0.99%`, `ref-into-the-ground 0.32%`, `ref-into-the-star 0.00%`, `ref-long-dusk 0.01%`, `ref-under-the-plate 2.12%`).
