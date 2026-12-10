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

### Real Apple Metal 3 Verification (`[gpu-lock]`, `apple · metal-3`, Chrome `159.0.8154.6`)
- Merged latest `origin/main` (`f41db5648`, merge commit `b4cd59396`, `pnpm install --frozen-lockfile --prefer-offline` up to date).
- **Targeted WebGPU browser tests (`--project chromium-isolated`):**
  - `src/terrain/materials/materials.browser.test.ts`: `2/2` PASS (`822 ms`)
  - `src/terrain/pass.browser.test.ts`: `18/18` PASS (`6.01 s`, `terrain golden: 0 of 9216 pixels differ`, `great-ring seam vs far: 2 of 9216 pixels differ`)
- **Paired ABA Apple Metal 3 `pnpm bench` (`--preset macbook --duration 4`, `after1` -> `before` [exact `origin/main` `f41db5648` WGSL] -> `after2`, settled internal resolution `2429x1518` out of `2880x1800`, `0` WebGPU/console errors across all 3 runs):**

| Scene (`high`, `2429x1518`) | Metric | Before (`f41db5648`) | After 1 | After 2 | Avg After | Raw Delta | `terrain/resolve` p50 Ratio (DVFS-norm) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `macbook-great-bare-high` | `gpu.terrain` p50 / p95 (ms) | `1.883` / `4.076` | `1.754` / `3.234` | `1.985` / `2.582` | `1.869` / `2.908` | `-0.7%` / `-28.7%` | `2.558 -> 2.467` (**`-3.6%`**) |
| `macbook-great-bare-high` | `gpu.frame` p50 / p95 (ms) | `5.492` / `11.692` | `5.376` / `9.525` | `5.669` / `7.049` | `5.522` / `8.287` | `+0.6%` / `-29.1%` | — |
| `macbook-coastal-high` | `gpu.terrain` p50 / p95 (ms) | `4.203` / `4.801` | `2.966` / `3.237` | `3.285` / `3.882` | `3.126` / `3.559` | **`-25.6%`** / **`-25.9%`** | `4.665 -> 4.221` (**`-9.5%`**) |
| `macbook-coastal-high` | `gpu.frame` p50 / p95 (ms) | `7.031` / `10.408` | `6.798` / `7.506` | `7.169` / `8.216` | `6.983` / `7.861` | `-0.7%` / **`-24.5%`** | — |
| `macbook-into-the-ground-high` | `gpu.terrain` p50 / p95 (ms) | `4.271` / `4.432` | `4.325` / `4.693` | `4.266` / `4.293` | `4.296` / `4.493` | `+0.6%` / `+1.4%` | `terrain/prepass` `2.890 -> 2.885` (`-0.2%`, flat) |
| `macbook-into-the-ground-high` | `gpu.frame` p50 / p95 (ms) | `7.895` / `8.227` | `8.000` / `8.807` | `7.900` / `8.237` | `7.950` / `8.522` | `+0.7%` / `+3.6%` | — |

- Notes on paired Metal 3 results:
  - Largest win is on `macbook-coastal-high` (`-25.6%` raw / `-9.5%` DVFS-normalized `gpu.terrain` p50, `-24.5%` `gpu.frame` p95), directly driven by `f16` fragment lighting + distant ocean Schlick Fresnel + water/cliff/canopy call-site gates.
  - `macbook-great-bare-high` improved `-3.6%` DVFS-normalized `terrain/resolve` p50 and `-28.7%` `gpu.terrain` p95 / `-29.1%` `gpu.frame` p95.
  - `macbook-into-the-ground-high` (heavily texture-bandwidth-bound on close-range triplanar rock layers) stayed neutral (`gpu.terrain` p50 `4.271` vs `4.266` on `after2`, `terrain/prepass` `2.890 -> 2.885`).
- Full `pnpm check` run recorded below on the final pushed commit.
