# 2026-12-10 — Terrain Metal 3 `shader-f16` Lighting, Noise Reuse & Steep-Slope Gating (`Refs #736`)

- **Tool / Model:** Antigravity (`gemini-4-neon-high`), worker `render-trees`
- **Branch:** `antigravity/perf-736-terrain-metal3-f16` (from `origin/main` `d3fb9b0ec`)
- **Scope (`4` files, strictly inside `packages/render/src/terrain/` + log):**
  - `packages/render/src/terrain/terrain.wgsl`
  - `packages/render/src/terrain/terrain-material.wgsl`
  - `packages/render/src/terrain/pass-lifecycle.test.ts`
  - `docs/log/2026-12-10-perf-736-terrain-metal3-f16.md`
  - Zero edits to `packages/core/`, `apps/web/`, `README.md`, `packages/render/src/post/`, `packages/render/src/trees/`, `packages/render/src/terrain/pass.ts`, or `pnpm-lock.yaml`.

## What changed

### 1. Fragment lighting & distant ocean reflection in `tf` / `tv3` (`packages/render/src/terrain/terrain.wgsl`)
- Converted fragment directional lighting vectors (`Nh`, `Lh`, `Vh`, `Hh`), clamped dot products (`ndotlH`, `ndoth`, `ndotvW`, `ndotlW`, `sunFwdBase`), Blinn-Phong land specular, water Fresnel (`omv`, `omv2`, `fresnel`), hemisphere ambient (`skyOcc`, `skyFill`, `groundFill`, `hemi`), diffuse (`diffuse`), and distant `TER_HAS_SUPPRESS` ocean Schlick Fresnel sky reflection (`Vwh`, `nwh`, `fresnelW`, `Rwh`, `horizonLift`, `skyRefl`, `outColor`) to `tf`/`tv3` (`f16` when `shader-f16` is enabled, `f32` fallback otherwise).
- Preserved numerical safety boundaries strictly in `f32`:
  - `let V = -in.camRelPos * invDist;` is normalized in `f32` before casting to `tv3` so world camera-relative offsets exceeding `f16` max (`65504.0`) never overflow.
  - Water GGX distribution (`a`, `a2`, `denom`, `ggxD`) remains in `f32` with `ndothW = clamp(f32(dot(Nwh, Hh)), 0.0, 1.0)` so `denom * denom` (down to `~3.9e-7`) never underflows to `0.0` or produces `Inf`/`NaN` from `f16` unit-dot overshoot.
  - Preserved `N: vec3<f32>`, `ndotl: f32`, `sunVis: f32`, and exact `pass.ts` splice anchors (`TERRAIN_NORMAL_ANCHOR`, `TERRAIN_LIT_COLOR_ANCHOR`).

### 2. Procedural geology, strata, canopy & macro weathering (`packages/render/src/terrain/terrain-material.wgsl`)
- **`surfaceStrataTint`:** Converted wrapped `phase` (`[-pi, pi]`) and Chebyshev harmonic chain (`s1..c9`) to `sm_f` (`f16`) while keeping large-altitude `fract(heightM * invStepM + warp + 0.5)` wrap in `f32`.
- **`applyCliffGeology`:** Converted `steepMask`/`distFade`/`weightH` and wrapped `[-pi, pi]` sedimentary `radA`/`radB` trig & `strataVal`/`bedGradZ` to `sm_f`; tightened fine crack octave (`fFine`, `detailPosM.xy * 0.25, 1023`) behind `d < 1400.0 && nearCrev * weightH > sm_f(0.001)`.
- **`applyTalusScreeTransitionCore` (+ preserved `applyTalusScreeTransition` wrapper):** Converted `bandBell`/`distFade`/`baseW` to `sm_f` and accepts `(hasApron, cachedApron)` via short-circuit `if (!hasApron)` to reuse `nearPatchA` (`detailPosM.xy * 0.125, 511`) without duplicating an 8 m gradient noise call on `0.30..0.42` slopes inside `145 m`.
- **`applyFarForestCanopyCore` (+ preserved `applyFarForestCanopy` wrapper):** Converted `distIn`/`distOut`/`slopeMask`/`baseMask`/`bumpFade` to `sm_f`, switches `cCrown`/`cGrove` to scalar `surfaceNoiseValH` beyond `18 km` where `bumpFade <= sm_f(0.005)`, and reuses macro weathering `gMassif` (`detailPosM.xy * 0.00390625, 15`) via `if (!hasStandX)` across `260 m .. 24 km` forested vistas.
- **`applyAlpineSnowSastrugi`:** Gated fine snow octave (`sFine`, `wAlong * 2.0, wAcross * 2.0, 255`) behind `if (nearFade > sm_f(0.001))` (`d < 1400 m`).
- **`evaluateTerrainSurfaceGrad`:**
  - Hoisted `nearPatchA`/`nearPatchB` and `cachedMassifVal` without extra VGPR duplication to feed macro weathering (`gMid` reuses `nearPatchB` inside `70..145 m`, and drops to scalar `surfaceNoiseValH` for `6..16 km` where `midGradFade <= 0.001`), talus (`hasApronNoise`/`nearPatchA`), and far canopy (`hasMassifVal`/`cachedMassifVal`).
  - Tightened call-site dispatch guards for geology (`materialId != 0u && snowMask < 0.95`, splitting `slope < 0.50 && d < 1200.0` talus vs `slope > 0.42` cliff), far canopy (`materialId == 2u && d > 260.0 && d < 26000.0 && slope < 0.38 && snowMask < 0.95`), and snow sastrugi (`d < 5500.0 && slope < 0.62`).
  - Preserved all existing public WGSL helper signatures (`applyFarForestCanopy`, `applyTalusScreeTransition`, `applyCliffGeology`, `applyAlpineSnowSastrugi`) and `<= 8` `textureSampleGrad` tap budget.

### 3. Unit & binary16 parity regression tests (`packages/render/src/terrain/pass-lifecycle.test.ts`)
- Added `uses shader-f16 fragment lighting, noise-cache reuse, and steep-slope gates with finite f32 parity (#736)` verifying:
  - Both `buildTerrainShaderWgsl(false)` (`f32`) and `buildTerrainShaderWgsl(true)` (`f16`) compose cleanly with all lighting, GGX, noise-cache, and steep-slope guards intact.
  - IEEE-754 binary16 simulation across 64 view/sun/roughness configurations stays finite with `< 1/255` max diff vs `f32` for Blinn-Phong lighting and Schlick Fresnel, keeps GGX positive & finite even under `f16` `dot > 1.0` overshoot, and keeps wrapped Chebyshev strata within `< 0.01` across `[-850 m, +11920 m]`.

## Verification

### Off-GPU verification (pre-`[gpu-lock]`)
- `pnpm exec biome check --write --vcs-enabled=false packages/render/src/terrain/pass-lifecycle.test.ts`: PASS (`1` file clean)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node --repeats 10 src/terrain/pass-lifecycle.test.ts src/terrain/materials/materials.test.ts`: PASS (`2/2` files, `35/35` tests x10 repeats in `5.32 s`)
- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`294/294` files, `2042/2042` tests in `5.42 s`)
- `pnpm check --browser=none --no-shared-browser`: PASS in `15 s` (`17/17` repo checks including `wgsl`, `7/7` turbo tasks: `@arcward/render` lint/typecheck/node `294/294` `2042/2042`, `@arcward/web` lint/typecheck/build/node `253/253` `1463/1463`)
- Hygiene scan: `0` banned test tokens, `0` `/Users/` paths, `0` `#8544` IP hits.

### Pending `[gpu-lock]`
- Paired real Apple Metal 3 `pnpm bench` comparison (`origin/main` baseline vs this branch on `macbook-great-bare-high`, `macbook-coastal-high`, `macbook-into-the-ground-high`) recording paired `gpu.terrain` & `gpu.frame` p50/p95.
- Full `pnpm check` including Chromium/WebGPU `@arcward/render:test:browser` on latest `origin/main` merge.
