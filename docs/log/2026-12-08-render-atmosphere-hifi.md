# 2026-12-08: `render-atmosphere-hifi` — Full Hillaire multiple scattering, froxel haze, light shafts & sky light (`#154`)

**Agent:** Antigravity (`[antigravity hydrogen-l-tf-xhigh]`)
**Issue:** `#154` (`docs/tasks/render-atmosphere-hifi.md`)
**Branch:** `antigravity/render-atmosphere-hifi-154` (from `origin/main` `ee79020`, PR `#303`)

## Scope (`owns`)

- `packages/render/src/atmosphere-hifi/**`
- `packages/render/workbench/atmosphere-hifi.html`
- `tools/bench/gpu-checks/render-atmosphere-hifi.ts`
- `docs/log/2026-12-08-render-atmosphere-hifi.md`

(Also uses temporary local additive mirrors of `#151` `contract-render-hifi` types/constants in `packages/render/src/atmosphere-hifi/contracts.ts` marked `TODO(#151)` so M1.5 development proceeds cleanly while PR `#334` awaits merge, leaving `packages/core/**` and M1 `atmosphere/**`, `sky/**`, `terrain/**`, `frame/**` completely untouched.)

## Design & Implementation Summary

1. **Physical Hillaire (2020) Flat-Slab / Ring-Band Model (`model.ts`, `uniforms.ts`, `common.wgsl`):**
   - Derives Rayleigh (`[5.802e-6, 13.558e-6, 33.1e-6]` scaled by normalized `tintRGB`), Mie (`mieG = 0.65`, scaled by `haze` and `hazeScale` dial), and tent-profile Ozone extinction from `RingSpec` (`airThicknessM`, `density`, `haze`, `star`, `tintRGB`) and `HifiArtDials`.
   - Applies `HIFI_SOLAR_IRRADIANCE = 14.0` to `SkyViewLUT` / `MultiScatterLUT` / `Froxel` radiance so daylight zenith blues, horizon aerial haze, and warm twilight sunsets align cleanly with ACES `ToneMap` (`exposure = 1.0`) and `TerrainPass`.
   - Zero-allocation 256-byte `packHifiAtmosUniforms` updates frame uniforms cleanly in float64.
2. **Precomputed LUTs & Static/Dirty Caching (`luts.ts`, `lut-shaders.ts`, `pass.ts`):**
   - Separated compute shaders (`HIFI_TRANS_SHADER_WGSL`, `HIFI_MS_SHADER_WGSL`, `HIFI_SKYVIEW_SHADER_WGSL`) avoid WebGPU read/write storage conflicts.
   - `TransmittanceLUT` (`128x32 rgba16float`) & energy-conserving `MultiScatterLUT` (`32x32 rgba16float`, `psi_ms = L_2nd / (1 - f_ms)`) rebuild **only** when ring/atmosphere/dials change.
   - `SkyViewLUT` (`192x96 rgba16float`) & `SkyLight` (`64 B` storage uniform `(up, side, down, sunAtCam)`) rebuild only when sun elevation, solar visibility, ring, or camera height crosses dirty thresholds (`0` rebuilds during steady horizontal pans).
3. **Aerial-Perspective 3D Froxel Volume (`froxel.wgsl`, `apply.wgsl`, `apply-pass.ts`):**
   - `32x16x16` (`laptop`, `65%` internal scale) / `32x16x32` (`hero`, `100%` native scale + procedural shadow-shaft modulation `hifiHeroShaftShadow`) single-column compute marcher.
   - Order-300 `AtmosphereHifiApplyPass` (`depthCompare: 'less'` for early-Z sky rejection) reads `3D froxel` trilinearly and blends seamlessly into `SkyViewLUT` at far horizons (`0.00%` golden seam discrepancy) plus `skyFarAtmosphere` for orbital/space re-entry.
4. **M1.5 Sky + Arch's Own Air & `SkyLight` (`skylight.ts`, `skylight.wgsl`, `hifi-sky.wgsl`, `hifi-sky-pass.ts`):**
   - Order-240 `HifiSkyPass` draws the analytic curved ring arch (`overviewAlbedo` + `overviewHeights`), rim walls, star/plates/artificial lights, and starfield composited with `SkyViewLUT` (matching `apply.wgsl` at the horizon) plus thin-air arch limb scattering modulated by `archBrightness`.
   - Order-20 `AMBIENT` compute shader (`skylight.wgsl`) integrates 128 Fibonacci hemisphere samples over `SkyViewLUT` + arch radiance into continuous `(up, side, down, sunAtCam)` irradiance across star horizon crossings.
   - Strictly gated behind `?flags=atmo-hifi` (`AtmosphereHifiPass.flag = 'atmo-hifi'`, `order = 20`), keeping M1 (`?flags=` unset) 100% untouched.
5. **Interactive Workbench & Real-GPU Check (`workbench/atmosphere-hifi.html`, `src/atmosphere-hifi/workbench.ts`, `tools/bench/gpu-checks/render-atmosphere-hifi.ts`):**
   - Supports instant single-frame toggling between `M1` and `M1.5 (?flags=atmo-hifi)`, `Hero` vs `Laptop` tiers, ring presets (`great`, `orbital`, `tuned`, `small`), 6 reference views (`First Light`, `Into the Star`, `High Day`, `Long Dusk`, `The Arch`, `Small Ring`), noon-to-dusk star-height sweep, and `hazeScale` / `archBrightness` dials.

## Verification & Measurements

### 1. Software Unit, Browser WebGPU, Golden & Repo Checks

- **`pnpm --filter @arcward/render test` (`30/30` files, `132/132` tests PASS):**
  - `src/atmosphere-hifi/luts.test.ts` (`4/4` PASS): flat-slab transmittance within `< 0.5%` of closed-form `analyticFlatSlabTransmittance`; multiple-scattering `albedo = 1` energy conservation (`f_ms < 1`, `(1 - f_ms) * psi_ms === L_2nd`, `< 1/pi + 0.02`); monotonic froxel haze & zero attenuation in vacuum orbital preset.
  - `src/atmosphere-hifi/skylight.test.ts` (`2/2` PASS): continuous monotonic `SkyLight` irradiance across star horizon crossing `[-0.1, +0.1]` (`|delta(el=0)| < 0.03`); `archBrightness` modulates curved arch contribution cleanly.
  - `src/atmosphere-hifi/pass.browser.test.ts` (`3/3` PASS): `?flags=atmo-hifi` discovery at `order = 20` (M1 unchanged when off); WebGPU compute + apply + `hifi-sky` compilation & horizon seam test across tiers (`laptop 16 <-> hero 32` dynamic froxel resize) and `archBrightness` dial; `atmo-hifi CPU per frame (software WebGPU): 0.629 ms` (`0.606 ms` re-run); `golden src/atmosphere-hifi/__golden__/atmo-hifi-seam-128x72.json: 0.00% pixels differ`.
- **`pnpm --filter @arcward/tool-bench test` (`5/5` files, `17/17` tests PASS).**
- **`node tools/check/src/cli.ts`, `lint`, `typecheck`: PASS (`0` errors, `0` warnings).**

### 2. Real Apple Metal 3 GPU Check (`pnpm bench --headless --gpu-check render-atmosphere-hifi`)

Full results and captured screenshots are committed at [`docs/log/gpu/2026-12-08-render-atmosphere-hifi.md`](gpu/2026-12-08-render-atmosphere-hifi.md) and `docs/log/gpu/2026-12-08-render-atmosphere-hifi/`.

- **Hardware:** `apple · metal-3` (`timestamps: true`), Chrome `159.0.8154.6`, `darwin arm64`, `1920x1080` (`dpr = 1`), zero console/GPU errors (`errors = 0`).
- **Laptop tier (`1248x702`, `65%` scale, `16` froxel slices, shafts off, budget `<= 0.90 ms`, `6s` pan):**
  - `gpu.atmosphere-hifi`: `p50 = 0.056 ms`, `p95 = 0.062 ms`
  - `gpu.atmo-hifi-apply`: `p50 = 0.806 ms`, `p95 = 1.314 ms`
  - **Combined (`atmosphere-hifi` + `atmo-hifi-apply`): `p50 = 0.863 ms`, `p95 = 1.377 ms` [`<= 0.90 ms` PASS]**
  - `gpu.hifi-sky`: `p50 = 0.704 ms`, `p95 = 1.508 ms` (`41.0 fps`, `gpu.tonemap p50 = 0.855 ms`)
- **Hero tier (`1920x1080`, `100%` native, `32` froxel slices, volumetric shafts on, budget `<= 1.10 ms`, `6s` pan):**
  - `gpu.atmosphere-hifi`: `p50 = 0.079 ms`, `p95 = 0.133 ms` (`0.227 ms` p50 even rebuilding `SkyViewLUT` + `SkyLight` on every frame across a `4s` continuous sun-height sweep, `240` rebuilds)
  - `gpu.atmo-hifi-apply`: `p50 = 1.453 ms`, `p95 = 2.450 ms` (combined `1.531 ms` p50 `[OVER]` vs `gpu.tonemap p50 = 1.576 ms`)
  - `gpu.hifi-sky`: `p50 = 1.240 ms`, `p95 = 1.523 ms` (`38.8 fps`)
  - **Same-session M1 baseline (`1920x1080`, `3.5s` pan):** `gpu.atmosphere = 1.436 ms` p50 (`1.513 ms` p95), `gpu.sky = 1.151 ms` p50, `gpu.tonemap = 1.534 ms` (`1.576 ms` in hero run).
  - **TBDR floor note (consistent with `#295` / `docs/log/2026-12-08-opt-295-gpu-atmosphere.md`):** On `apple · metal-3` at native `1920x1080`, every standalone `rgba16float` fullscreen pass (`loadOp: 'load'`, `storeOp: 'store'`) incurs a `~1.25–1.55 ms` TBDR memory load/store floor (`gpu.tonemap = 1.576 ms`). M1.5's `atmo-hifi-apply` runs faster than `gpu.tonemap` (`1.453 ms < 1.576 ms`) and adds `+0.017 ms` apply (`+0.079 ms` compute = `+0.095 ms` total) over M1's single-scatter `AtmospherePass` (`1.436 ms`). Native-1080p standalone TBDR bandwidth scaling awaits M1.5 `#157` (`render-taa` internal resolution scaling).

### 3. Star-Height Sweep (`orbital`, `hero`, `h = 600 m`, GPU `SkyLight` Readback)

| `t` | `sun.z` | `skyLight.up` RGB | `skyLight.side` RGB | `sunAtCam` RGB |
| ---: | ---: | --- | --- | --- |
| `0.500` | `0.9780` | `(0.080, 0.163, 0.465)` | `(0.139, 0.183, 0.347)` | `(0.965, 0.803, 0.645)` |
| `0.350` | `0.5749` | `(0.070, 0.142, 0.395)` | `(0.107, 0.156, 0.298)` | `(0.942, 0.752, 0.541)` |
| `0.280` | `0.1833` | `(0.056, 0.105, 0.241)` | `(0.076, 0.118, 0.191)` | `(0.831, 0.534, 0.219)` |
| `0.262` | `0.0737` | `(0.046, 0.067, 0.119)` | `(0.059, 0.074, 0.087)` | `(0.630, 0.254, 0.031)` |
| `0.254` | `0.0246` | `(0.033, 0.037, 0.044)` | `(0.042, 0.039, 0.030)` | `(0.381, 0.087, 0.000)` |
| `0.248` | `-0.0123` | `(0.015, 0.013, 0.016)` | `(0.018, 0.014, 0.011)` | `(0.000, 0.000, 0.000)` |

### 4. Visual Inspection (`1920x1080`, HUD hidden)

- Inspected `ref-01-first-light.png`, `ref-02-into-the-star.png`, `ref-03-high-day.png`, `ref-04-long-dusk.png`, `ref-05-arch.png`, `compare-m1-orbital-lowsun.png` vs `compare-m15-orbital-lowsun.png`, and `compare-small-arch-1.0.png` vs `compare-small-arch-2.5.png` (committed under `docs/log/gpu/2026-12-08-render-atmosphere-hifi/`).
- Confirmed zero HUD overlap, zero terrain/sky horizon seam, rich multi-scattered golden-to-cobalt sunset/dawn gradients, sunlit ocean glare & haze depth over mountains, clean `archBrightness` modulation on the curved habitable ring arch, and clean containment rock walls in `small-arch` (`hitWall` excluded from `archBrightness` and `hskyArchOwnAir`).

### 5. Round-2 Copilot Review & Verifier Fixes

- **Froxel `d = 0` identity (`froxel.wgsl`, `luts.ts`, `luts.test.ts`):** Aligned `s = 0` to `d = 0` `(0,0,0,1)` identity and `s = 1..N-1` to `(s/(N-1))^2 * maxDist`, matching `apply.wgsl`.
- **Far-shell irradiance parity (`common.wgsl`, `apply.wgsl`):** Added `HIFI_INV_SOLAR = 1.0 / 14.0` and normalized `u.star.xyz * HIFI_INV_SOLAR` before `skyFarAtmosphere`.
- **Vacuum arch isolation (`hifi-sky.wgsl`, `skylight.wgsl`, `skylight.ts`):** Bypassed `hskyArchOwnAir` and zeroed `archAirDepth` when `isVacuum`, preserving `archBrightness` on the vacuum ring surface.
- **No synchronous CPU mirrors in `encode()` (`pass.ts`, `uniforms.ts`, `pass.browser.test.ts`):** Removed per-frame CPU `SkyView`/`MultiScatter`/`SkyLight` mirrors from `encode()`; added `#lastSkyLightKey` plus non-blocking `64 B` `#skyLightStaging` GPU readback powering `stats.skyLight`, and extracted opt-in `computeDiagnosticSkyLightCpu(ctx)` using `effectiveSkyVis`.
- **`SkyLight` arch geometry math (`skylight.wgsl`, `skylight.ts`):** Fixed cylinder discriminant (`b*b + a*cCyl`), viewing cosine (`qx*dir.x + qz*dir.z`), and local-frame `max(0.0, sL.z)`.
- **Overview linear RGB upload (`workbench.ts`):** Removed sRGB `**(1/2.2)` encoding on `rgba8unorm` `overviewAlbedo` bytes so distant arch and near terrain match albedo.
- **`small-arch` containment walls (`hifi-sky.wgsl`):** Excluded `hitWall` from `archBrightness` and `hskyArchOwnAir` (`hitRing && !hitOuter` only) and toned down `wallDiffuse`, eliminating wall-edge blowup in `compare-small-arch-*`.
- **GPU check symmetry (`render-atmosphere-hifi.ts`):** Required non-empty `!prep || !apply` histograms and applied identical `[PASS]` / `[OVER]` budget scoring across both `hero` and `laptop` tiers.
- **Re-verified locally (`132/132` `@arcward/render` tests, `17/17` `@arcward/tool-bench` tests, `biome check`, `tsc --noEmit`, `tools/check`, and silent Metal 3 `pnpm bench --headless --gpu-check render-atmosphere-hifi`):** `0.00%` golden diff, `0` errors. Holding auto-merge pending `#151` (`PR #334`) landing so `contracts.ts` can swap cleanly onto `@arcward/core`.
