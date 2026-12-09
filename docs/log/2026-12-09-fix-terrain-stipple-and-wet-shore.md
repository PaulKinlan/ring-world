# 2026-12-09 — Fix close-up terrain grass stipple tiling & surfaces-ON wet-sand shoreline rim

**Tool / Model:** Antigravity (Gemini 4 Neon)  
**Branch:** `antigravity/fix-terrain-stipple-and-wet-shore`  
**Context:** Live Metal 3 Visual QA Defect #4 (`#2835` — `06-velvet-ridge-ground.png` close-up grass stipple tiling and missing wet-sand shoreline rim when `?flags=surfaces` is active).

## Root Causes

1. **Repeating `1.5 m` polka-dot stipple on close-up grass (`0..50 m`) with `?flags=surfaces` ON:**
   - When `surfaces` is active, `pass.ts` disables procedural `detailQuality` (`let detailQuality = 0.0;`) in `terrain.wgsl`.
   - `Moss002` tiles at `1.5 m` (`defaultTileSizeM = 1.5`), `macroBlend = smoothstep(8, 42, d)` is `0` below `8 m`, `sampleMacroHr && !useFine` skips macro height until `d > 220 m` (`#1579`), `cavFlat = 2.0` amplified cushion-moss height into `0.56..1.32` polka-dot contrast, and analytical macro breakup (`gMid`/`gFar`) didn't engage until `d > 70 m`.
2. **Wet-sand shoreline rim clobbered & misclassified as ice (`5u`) when `?flags=surfaces` is ON:**
   - `terrain.wgsl` applied `wetShoreBand` (`roughness -> 0.22`) *before* `TERRAIN_NORMAL_HOOKED` / `TERRAIN_NORMAL_SURFACES_FAR_HOOKED`.
   - `classifyTerrainSurfaceId()` then saw `roughness < 0.50` and misclassified wet coastal sand as `5u` (ice/metal), after which `albedo = surfRes.albedo; roughness = surfRes.roughness;` completely overwrote the wet shoreline darkening.

## What Changed

- **`packages/render/src/terrain/terrain-material.wgsl`** (zero extra texture fetches, all `#1579` guards preserved):
  - Added close/mid-range analytical patch variation + gentle organic domain warp (`nearPatchA` `~8 m` mask `511`, `nearPatchB` `~32 m` mask `127`, exact `4096 m` periodic wrap via existing `surfaceNoiseGrad`) on flat cover (`flatDetailPos` passed to `s0` planar tap only, keeping cliffs/strata crisp).
  - Moderated `cavFlat` specifically on soft organic meadow cover (`isOrganicMeadow = materialId == 2u && !sandOverride`: `0.92x`, clamped `0.84..1.15`) while preserving crisp `2.0x` (`0.56..1.32`) on sand and `2.75x` (`0.44..1.38`) on scree/rock.
  - Added close-range (`0..145 m`) multi-scale organic meadow/ground patch luminance, botanical warm/cool hue shift, roughness modulation (`±0.05`), and gentle rolling slope perturbation.
- **`packages/render/src/terrain/pass.ts` (`TERRAIN_NORMAL_HOOKED` & `TERRAIN_NORMAL_SURFACES_FAR_HOOKED`):**
  - Classified and shaded surfaces from pre-wet-rim `mat.rgb` / `mat.a` so wet beaches are never misclassified as ice (`5u`).
  - Applied an organically noise-modulated (`wetCrestM = 1.65 + shoreNoise * 0.55` near, matching `1.925` far for a seamless `530 m` boundary) darkened wet-sand swash rim (`albedo *= mix(1.0, 0.46, surfWetShore)`, `roughness = mix(roughness, 0.16, surfWetShore * 0.90)`) strictly when `surfaceMat.flags.x > 0.0` (100% bit-exact when `surfaces` is OFF).
- **Tests:**
  - `packages/render/src/terrain/materials/materials.test.ts`: verifies organic meadow domain warp, cavity moderation, close-up hue variation, and zero extra `textureSampleGrad` calls (`<= 8`).
  - `packages/render/src/terrain/water-glint.browser.test.ts`: verifies pre-wet-rim `mat.rgb`/`mat.a` classification + `surfWetShore` hook AND adds a live WebGPU test with `TerrainSurfacesPass` active confirming dry upland sand stays significantly brighter than the darkened wet-sand shoreline rim with zero WebGPU validation errors.

## Verification

- `biome check packages/render/src/terrain`: PASS (`0` issues)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS (`0` errors)
- `node tools/check/src/cli.ts`: PASS (all 13 checks)
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/`: **13/13 files, 93/93 tests PASS**
- Real GPU Chromium WebGPU tests (`materials.browser.test.ts`, `surfaces-wiring.browser.test.ts`, `water-glint.browser.test.ts`, `pass.browser.test.ts`): **4/4 files, 25/25 tests PASS** (`terrain golden: 0 of 9216 pixels differ`).
