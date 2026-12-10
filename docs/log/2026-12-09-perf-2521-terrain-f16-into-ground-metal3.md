# Session Log — 2026-12-09 — `perf-2521-terrain-f16-into-ground-metal3`

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`), swarm worker `@render-post`
- **Issue Refs:** `Refs #736, #2280, #2521`
- **Base / Branch:** Rebased onto `origin/main` (`cabfa1e3`, preserving `#2596` `feat-render-terrain-geology`), pushed to `origin/antigravity/perf-2521-terrain-f16-into-ground-metal3`

## What I Did

1. **Conditional `shader-f16` Half-Precision Path (`terrain-material.wgsl`, `terrain.wgsl`, `pass.ts`):**
   - Added `sm_f` / `sm_v2` / `sm_v3` / `sm_v4` aliases in `packages/render/src/terrain/terrain-material.wgsl` and `tf` / `tv2` / `tv3` / `tv4` aliases in `packages/render/src/terrain/terrain.wgsl`.
   - `buildTerrainShaderWgsl(useShaderF16 = false)` keeps pure `f32` WGSL by default (standalone callers and devices without `shader-f16`) and prepends `enable f16;` + swaps precision aliases to `f16`/`vec*<f16>` when `device.features?.has('shader-f16')` is true in `TerrainPass.init()`.
   - Kept all vertex transforms, tile/ring coordinates, derivatives (`dpdx`/`dpdy`), `matUv`/`pMatUv`, `detailPosM`, `shoreWater`, `strata` periodic phase, `surfaceNoiseGrad`/`Val` lattice `floor(p)` + `p - floor(p)`, specular `pow(ndoth, shininess)` / GGX denominator, `SurfaceMaterialResult`, `PrepassOut`, and uniform structs strictly `f32` (`0` seams, `0` z-fighting, `0` `NaN`s). Added `surfaceSafeNormalizeH` (`1e-4` floor avoids `1e-10` underflow to `0` in `f16`).
   - Updated `#2596` procedural geology functions (`applyCliffGeology`, `applyTalusScreeTransition`, `applyAlpineSnowSastrugi`), `applyFarForestCanopy`, `evaluateTerrainSurfaceGrad`, and `evaluateTerrainSurfaceFar` symmetrically to `sm_f`/`sm_v3`/`surfaceNoiseGradH`/`surfaceNoiseValH`.

2. **Unified Dominant Triplanar Dispatch & Scalar Noise (`terrain-material.wgsl`, `pass.ts`):**
   - Replaced the 4 sequential `surfaceSamplePlanarTap` + 4 conditional `surfaceSampleLayer` branches in `evaluateTerrainSurfaceGrad` with a single dominant-slot selection (`domSlot` / `domId` / `domW`) + 1 `surfaceSampleLayer` call, eliminating duplicated inlined triplanar bodies and double Z-axis sampling on the dominant layer.
   - Added minor-layer macro pruning + fast exit in `surfaceSamplePlanarTap`, and scalar `surfaceNoiseValH` for noise sites that discard derivatives (`cStandX`, `shoreNoise`, `d >= 16000` far macro noise in both `evaluateTerrainSurfaceGrad` and `evaluateTerrainSurfaceFar`).

3. **WGSL `override` Specialization & Zero-Alloc Cache (`pass.ts`, `materials/library.ts`):**
   - Added `TER_HAS_AO`, `TER_HAS_DETAIL`, `TER_HAS_SUPPRESS`, `TER_HAS_STRATA`, `TER_HAS_CANOPY`, `TER_HAS_SNOW`, and `TER_SURFACES_ACTIVE` pipeline-overridable constants while keeping all existing unit-test contract substrings intact.
   - Exposed `readonly province: ProvinceSurfaceSet` getter on `SurfaceLibrary` (`materials/library.ts`).
   - Added pre-allocated zero-allocation specialization tables (`M1_SPEC_CONSTANTS`, `SURF_SPEC_CONSTANTS`, `SURF_FAR_SPEC_CONSTANTS`, `PREPASS_SPEC_CONSTANTS`) and `#spec*` caches in `TerrainPass` with lazy `createRenderPipelineAsync` compilation, baseline pipeline fallback on frame 1, `#initToken` fencing across `destroy()` / `init()`, and `0` per-frame `encode()` / `prepass()` heap allocations.

4. **Tests (`pass-lifecycle.test.ts`):**
   - Added unit tests verifying `buildTerrainShaderWgsl(false)` vs `buildTerrainShaderWgsl(true)`, all 7 `override` declarations, unified dominant triplanar WGSL, `shaderF16Enabled` adapter gating, zero-duplicate lazy specialized `createRenderPipelineAsync` resolution, and stale async pipeline fencing across `destroy()`.

## Measurements

### Apple Metal 3 ABBA & Parity (`verify-terrain-final.mts --reps=8`, `errors: []`, `hasF16: true`, `hasTs: true`, vs `origin/main` `cabfa1e3`)

| Scene (`W x H`, Quality, Mode) | `drawnTiles` | `BASE_main` p10 -> `CAND_live` p10 | `p10` Delta | `pairedMedPct` (`selfCheck`) | Color Parity `gt1e3` / `gt1e3Rel` / `maxAbs` / `nans` | Pure-`f32` Fallback `gt1e3` / `maxAbs` |
| --- | --- | --- | --- | --- | --- | --- |
| `into_ground_1440p` (`2560x1440` high, surfaces) | 255 | `3.3853 -> 2.9906 ms` | **-11.66%** | `-5.67%` (`-1.41%`) | `0` / `0` / `0.000092` / `0` | `0` / `0.000008` |
| `bare_land_1440p` (`2560x1440` high, surfaces) | 253 | `3.6569 -> 3.2010 ms` | **-12.47%** | `-2.87%` (`+6.97%` P-state noise) | `0` / `0` / `0.000069` / `0` | `0` / `0.000008` |
| `flying_high_1440p` (`2560x1440` high, surfaces far) | 248 | `1.7190 -> 1.6029 ms` | **-6.75%** | `-2.97%` (`-0.38%`) | `7251` / `282` (`0.05%`) / `0.083618` / `0` | `209` / `0.083496` (default constants: `0` bitDiffs) |
| `laptop_1080p_low` (`1920x1080` low, surfaces) | 181 | `1.9718 -> 1.7699 ms` | **-10.24%** | `-5.62%` (`-0.22%`) | `0` / `0` / `0.000298` / `0` | `0` / `0.000008` |
| `m1_bare_1440p` (`2560x1440` high, `fsM1` bare) | 253 | `1.2500 -> 1.1909 ms` | **-4.73%** | `-3.52%` (`+1.78%`) | `0` / `0` / `0.000046` / `0` | `0` / `0` |

- **Prepass (`into_ground_1440p`, `rgba8unorm` normalRoughness + `rg16float` motion):** `0.9057 -> 0.9027 ms p10`, `maxByteDiff = 1`, `gt2Byte = 0` (`CAND_f32`: `bitDiffs = 0`). Zero prepass diff (`bitDiffs = 0`) on `m1_bare_1440p` with `TER_SURFACES_ACTIVE = 0`.
- **SwiftShader Parity (`--swift`):** `into_ground_1440p`, `m1_bare_swift`, `flying_high_swift`: `bitDiffs = 0`, `gt1e3 = 0`, `nans = 0`, `maxAbs = 0` across both `CAND_live` and `CAND_f32`.

## Checks Run

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/terrain/pass.browser.test.ts src/terrain/surfaces-wiring.browser.test.ts src/terrain/water-glint.browser.test.ts src/terrain/ocean-seam.browser.test.ts src/terrain/queue.browser.test.ts src/terrain/materials/materials.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: `7/7` files, `31/31` tests PASS on Apple Metal 3 (`9.47s`, `terrain golden: 0 of 9216 pixels differ`).
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/`: `13/13` files, `95/95` tests PASS.
- `pnpm exec biome check packages/render/src/terrain/ docs/log/2026-12-09-perf-2521-terrain-f16-into-ground-metal3.md`: PASS.
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web run build`: PASS.
