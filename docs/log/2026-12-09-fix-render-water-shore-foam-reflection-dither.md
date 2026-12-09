# Log: Fix Dusk Shoreline Foam Glow & Calm-Water Reflection Dither (`packages/render/src/water`)

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/fix-render-water-shore-foam-reflection-dither`
- **Scope:** Strictly `packages/render/src/water/{water.wgsl,pass.test.ts}` + this log (100% disjoint from `packages/render/src/reflections/`).

## Root Causes Verified Live on Apple Metal 3 (`amber-hollow/ba-bos`, `1440×900 high`)

1. **Neon-white 2-px shoreline strip in daytime & dusk shadow (`t=0.40` / `t=0.75`):**
   - `water.wgsl` applied a constant `0.15` floor on `skyAmbient` (`mix(0.03..0.05, 0.18..0.38, 0.15 + 0.85 * sunVis)`) multiplied by `1.8 * water.rapids.w` for `foamLit`, ignoring sun elevation (`L.z`) and causing shadowed dusk/night foam to blow out to neon white under auto-exposure.
   - Shoreline foam added `+ shoreBand * 0.44` uniformly across all water body kinds (including calm inland ponds `kindId == 2` and slow riverbanks `3/4`), saturating `smoothstep(0.24, 0.78, ...)` to `1.0` everywhere along the iso-depth line.
   - Right at the `0..0.26 m` bank contact edge where quarter-res SSR confidence drops to `0`, full grazing Fresnel (`~0.85`) reflected the unoccluded bright sky probe as a sharp 1-px hairline along dark banks.
2. **Visible crosshatch/checkerboard dither inside calm-water sky reflections:**
   - `rippleFieldGradMip` sampled `rippleTex` (4 texels per value-noise cell) at `mip = 0` with heavy rotated-octave weight (`0.35`), injecting a sharp `36.87°` value-noise lattice into both `fs` and 8-bit `waterSurface` prepass normals (`octEncode`).
   - `fs` then re-distorted `reflectionTex` with a single point sample at `screenUv + N.xy * 0.018`, double-bending already wave-traced quarter-res SSR blocks into a crisp diagonal crosshatch.

## Changes Made

- **`packages/render/src/water/water.wgsl`:**
  - Attenuated `skyAmbient` and `foamLit` by `dayLight = sunVis * clamp(L.z * 2.5 + 0.12, 0.0, 1.0)` with physically proportioned twilight floor (`vec3(0.010, 0.014, 0.022)`) and `foamIrrad = sunCol * (ndotl * sunVis * 1.15) + skyAmbient * 1.15`.
  - Added water-kind-scaled, multi-frequency organic shoreline foam breakup (`shoreKindGain`, `shorePatch`, `shoreLace`, `warpedDepth`, `innerFade`, `patchGate`) keeping lively scalloped coastal surf on open seas (`kindId == 1`) and full whitewater on rapids/waterfalls while removing solid white stripes on calm inland ponds.
  - Added grazing bank horizon occlusion (`shoreHorizonOcc = smoothstep(0.02, 0.26, depthM)`) on `fresnel` and softened hero shoreline alpha feather (`0.08 -> 0.14 m`) to eliminate the 1-px sky-probe contact hairline.
  - Applied hardware trilinear mip bias (`+0.45` / `+0.90`) in `rippleFieldGradMip`, smoothed calm-water prepass normals in `evaluatePrepassWaterNormal`, reduced redundant reflection UV kick (`0.018 -> 0.006`), and added a 4-tap diagonal bilinear `sampleSmoothWaterReflection` helper that rejects dry `0.0` bank texels.
- **`packages/render/src/water/pass.test.ts`:**
  - Added unit regression test pinning all dusk lighting, organic shoreline breakup, bank horizon occlusion, and reflection smoothing invariants in `WATER_SHADER_WGSL`.

## Verification

- `node tools/check/src/cli.ts`: PASS (all 13 checks)
- `biome check packages/render/src/water/`: PASS (`0` issues)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- Node Vitest `packages/render/src/water/`: **5/5 files, 33/33 tests PASS**
- Chromium WebGPU (`chromium-isolated`) `packages/render/src/water/pass.browser.test.ts`: **PASS**
- Live Apple Metal 3 visual verification (`1440×900 high`, `amber-hollow/ba-bos` at `09:36` & `18:00` + `basne-gen` ocean coast): confirmed dusk neon shoreline bar and calm-water reflection crosshatch dither are 100% resolved at steady `59–60 fps` (`16.7 ms`, `0` errors).
