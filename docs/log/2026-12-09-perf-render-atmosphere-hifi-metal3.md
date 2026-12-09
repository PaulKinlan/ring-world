# 2026-12-09 — Real Apple Metal 3 Audit & WGSL Optimization of `atmosphere-hifi` (`Refs #736`)

Tool / Model: `antigravity` (`render-taa`, `hydrogen-l-tf-high`)  
Branch: `antigravity/perf-render-atmosphere-hifi` (based on `origin/main` `126a5044`)

## Hardware Profile & X-Ray Findings (`apple · metal-3`, `--headless`)

1. **Isolated Baseline (`packages/render/src/atmosphere-hifi/bench-isolated.ts`, single-pass non-overlapped active-clock):**
   - `prepareSteady` (3D froxel compute): `0.009–0.017 ms` (`laptop` / `1080p` / `1440p`)
   - `prepareRebuild` (SkyView + SkyLight + froxel): `0.034–0.046 ms`
   - `apply` (`atmo-hifi-apply`, `1440p`): `0.108–0.110 ms` total (`nullApply=0.070–0.075 ms`, net shader `0.035–0.039 ms`)
   - `hifiSky` (`1440p`): `0.168 ms` (`noon`, net `0.100 ms`), `0.199 ms` (`dusk`, net `0.127 ms`), `0.246 ms` (`night`, net `0.171 ms`) — ~70% of pass group time.

2. **`1440p` X-Ray Breakdown (`hifi-sky.wgsl`, base `min = 0.2369–0.2375 ms`):**
   - Procedural starfield + galactic dust band (`hskyStarfieldVisible`): `-31%` (`~0.074 ms`)
   - Rim-wall intersection + shading registers (`hskyShadeWall`): `-10%`
   - Star disc & glare evaluation (`hskyEvalStar`): `-7.5%`
   - Per-pixel analytic ray differential `pixAng`: `-4%`
   - Near-atmosphere LUT lookup + arch shading: `~2%` each

## Changes Landed (Strictly Inside Owned `atmosphere-hifi/` Files)

1. **`packages/render/src/atmosphere-hifi/hifi-sky.wgsl`:**
   - **Specialize `hskySampleSurfaceLight` by `HSKY_LIGHT_KIND` (`0u` squares, `1u` orbital, `2u` artificial, `3u` dynamic fallback):** Eliminates dead Scheme A/C branches (notably `artificialLightSampleAtVec4`) from `HSKY_LIGHT_KIND == 1u` orbital shaders (`-4.3%..-4.5%` alone).
   - **Disjoint register lifetimes + `wallPhi` deferred into `hskyShadeWall`:** Shades surfaces (`col = shaded * surfaceCov`) *before* `hskyStarfieldVisible` (`col += stars * (1.0 - surfaceCov)`), letting surface VGPRs (`wallHOverR`, `wallSideSign`, `tWall`, `tRing`, `tau2`, `ringUNorm`) expire before starfield registers allocate, and removes `tReenter` division from pure-sky pixels (`!hitInnerOrWall`).
   - **Starfield & `hskyEvalStar` ALU cuts:** Vectorizes `hskyVnoise2` across all 4 lattice corners in `vec4<u32>` SIMD arithmetic, replaces float threshold conversions on the `99%+` reject path of `hskyStarLayer` with exact IEEE-f32 integer cutoffs (`0xfdf3b580u` for `0.992`, `0xfed91681u` for `0.9955`), and skips `acos`/`hskyFastAcos` in `hskyEvalStar` (`kind == 1u`) when `glareBase <= 0.0` outside the star disc cone.
2. **`packages/render/src/atmosphere-hifi/common.wgsl`, `lut-shaders.ts`, `froxel.wgsl`:**
   - Added `hifiSampleTransPreU` and `hifiSampleMsPreU` in `common.wgsl` (preserving `hifiSampleTrans` and `hifiSampleMs` verbatim) and hoisted loop-invariant `textureDimensions` and `sunDir.z` U-coordinates out of march loops in `buildMultiScatter`, `buildSkyView`, and `buildFroxel`.
3. **`packages/render/src/atmosphere-hifi/apply.wgsl`:**
   - Cancelled positive `rayLen` out of the two fast-path plane inequalities (`max(in.ray.z, 0.0) <= safeDepth * in.nearParams.x` and `abs(in.ray.y) <= safeDepth * wallDist`).
4. **`packages/render/src/atmosphere-hifi/guards.test.ts`:**
   - Added structural verification tests for lighting specialization, hoisted LUT U-coords, integer star thresholds, and `glareBase <= 0` skip.

### Tested & Dropped Variants (Metal 3 ABBA)
- Moving uniform scalars into 2 extra `@interpolate(flat)` `VOut` varyings regressed `1440p` `hifiSky` (`0.168 -> 0.181 ms`). Dropped.
- Lazy `pixAng` gating on pure sky increased branch divergence/registers (`+9.3%` at night, `-8.3%` vs `-13.4%` at noon). Dropped.
- Branchless `select` rewrite of `hifiFastAtan2` regressed `night` median (`-2.5%` vs `-9.4%`). Dropped.

## Measurements & Parity (Apple Metal 3)

- **Paired in-process Metal 3 ABBA (`c4_disjointReg` vs `origin/main`, `1440p`, `n=16` mirrored rounds):**
  - `noon` (`HSKY_STAR_MODE=0`): `0.1855 -> 0.1606 ms` med (**`-13.4%`**), min `0.1723 -> 0.1506 ms` (`-12.6%`)
  - `dusk` (`HSKY_STAR_MODE=2`): `0.2419 -> 0.2167 ms` med (**`-10.4%`**), min `0.2371 -> 0.2161 ms` (`-8.9%`)
  - `night` (`HSKY_STAR_MODE=2`): `0.3462 -> 0.3138 ms` med (**`-9.4%`**), min `0.2432 -> 0.2161 ms` (`-11.1%`)
- **Isolated `bench-isolated` snapshots (`origin/main` baseline -> branch):**
  - `hero-1080p`: `noon` `0.096 -> 0.092 ms` (`net 0.056 -> 0.049 ms`), `night` `0.142 -> 0.124 ms` (`net 0.101 -> 0.085 ms`)
  - `hero-1440p`: `noon` `0.168 -> 0.159 ms`, `dusk` `0.199 -> 0.186 ms`, `night` `0.246 -> 0.233 ms`
- **`rgba16float` parity vs saved `origin/main` captures (`256x144` x 5 scenes = `184,320` pixels):**
  - `orbital-dusk`: `bitDiffs=0`, `maxAbsDiff=0.000e+0`, `pctGt1e3=0.0000%`
  - `orbital-noon`: `bitDiffs=0`, `maxAbsDiff=0.000e+0`, `pctGt1e3=0.0000%`
  - `orbital-night`: `bitDiffs=0`, `maxAbsDiff=0.000e+0`, `pctGt1e3=0.0000%`
  - `great-noon`: `bitDiffs=0`, `maxAbsDiff=0.000e+0`, `pctGt1e3=0.0000%`
  - `orbital-exo`: `bitDiffs=0`, `maxAbsDiff=0.000e+0`, `pctGt1e3=0.0000%`
  *(Note: fp16-output parity verified on Metal 3 across all 5 scenes.)*

## Checks Verified After Final Edit

- `chromium-isolated src/atmosphere-hifi/pass.browser.test.ts` (Metal 3): **`8/8` PASS** (`0.02%` golden)
- `vitest run src/atmosphere-hifi --project node`: **`5/5` files (`26/26` tests) PASS**
- `@arcward/render` Node suite: **`148/148` files (`947/947` tests) PASS**
- `pnpm exec biome check packages/render/src/atmosphere-hifi`: PASS (`Checked 21 files`, `0` fixes)
- `pnpm --filter @arcward/render typecheck`: PASS
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web build`: PASS (`649ms`)
