# 2026-12-10 — Milestone #150 Deep-Sky Bundle Polish (`galactic-band` + `rim-meteors`)

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Branch:** `antigravity/feat-render-deep-sky-milestone-150-polish`
- **Scope:** Strictly `packages/render/src/galactic-band/{model.ts,galactic-band.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` and `packages/render/src/rim-meteors/{placement.ts,rim-meteors.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log.

## Summary of Fixes

### 1. `packages/render/src/galactic-band/**` (`?flags=galactic-band`, order `263`)
- **`model.ts`:** Exported overflow-safe `wrapGalacticBandAbsS(pos, circM)` using modular `TILE_BASE_M` reduction so extreme tile indices (`ts0 = 1e305`) remain finite in `[0, circM)` instead of collapsing to `0`; normalized `-0 -> 0`; widened `shouldSkipGalacticBand` / `computeGalacticBandVisibility` ring types with optional `generator` so defaulted Option B `'oneill-banded-v1'` cylinders resolve cleanly to 3 window pairs; wrapped `inertialAngleRad` via `floorMod(..., 2*PI)` and guarded non-finite inputs in `evaluateGalacticOpenSpaceMask`.
- **`galactic-band.wgsl`:** Added Metal-3-`-ffast-math`-safe ordered-comparison `f32` hue-preserving `clampGalacticBandHdr(rgb, maxHdr)` (zero self-equality, zero `discard;`, zero `pow()`, zero derivatives), replacing channel-wise `min` desaturation; upgraded `visibility`, `rayLen2`, `horizonVis`, `spaceMask`, `a`, `disc`, `tRing`, `airFade`, `hueMix`, `pixAng`, and `animT` guards to ordered-comparison finite checks before `f16` conversion.
- **`pass.ts`:** Removed bare `GPUShaderStage`/`GPUBufferUsage` globals; exported `GALACTIC_BAND_SHADER_F16_WGSL`; added generation-guarded `shader-f16 -> f32` compile fallback and async-to-sync pipeline creation fallback; moved coalesced (`shared?.hasDepth || shared?.hasReadOnlyDepth`) + standalone target/layout/frameUniforms checks before packing or `writeBuffer`; wrapped `camAbsS` with `wrapGalacticBandAbsS` and passed `(0, camAbsS)` into `writeSkyCameraUniforms`; added zero-allocation bit-exact `Uint32Array` uniform deduplication (`lastUploadedBytes === 0` on steady-state / `reducedMotion` frames) and nested standalone `try/finally` attachment cleanup.

### 2. `packages/render/src/rim-meteors/**` (`?flags=rim-meteors`, order `268`)
- **`rim-meteors.wgsl`:** Replaced Early-Z-breaking `discard;` in `fsRimMeteor` with `if (!(vNorm < 1.0)) { return vec4<f32>(0.0); }` under `depthWriteEnabled: false` additive blending; zero-initialized `VOut` and upgraded vertex culls (`rawIntensity`, `headClip.w`, `tailClip.w`, `segLenPx`) + pre-`f16` varying clamps to Metal-3-`-ffast-math`-safe ordered-range checks; added hue-preserving `clampRimMeteorHdr(rgb, 2.2)` (zero self-equality, zero `pow()`, zero derivatives) returning alpha `0.0`.
- **`placement.ts`:** Exported overflow-safe `wrapRimMeteorsAbsS(pos, circM)` (fixing `ts0 = 1e305` overflow in the prior fallback); bounded extreme `timeS > 1e9` via `floorMod(timeS, 86_400)` in `packRimMeteorsInto` so `cycleIdx * periodS` cannot produce `Infinity - Infinity = NaN`; normalized whitespace/case for `'wrecked'` in `rimMeteorsSkipReason`; added `lastUploadedBytes` and `lastUsedF16` to `RimMeteorsPassStats`.
- **`pass.ts`:** Removed bare `GPUShaderStage`/`GPUBufferUsage` globals; exported `RIM_METEORS_SHADER_F16_WGSL`; added generation-guarded `shader-f16 -> f32` compile fallback (`usedF16` + `stats.lastUsedF16`); moved `coalesced` (`shared?.hasDepth || shared?.hasReadOnlyDepth`) + standalone target/`frameUniforms` checks before packing or `writeBuffer`; switched both coalesced and standalone paths to unified 5-arg `applySharedColorViewport`; wrapped `animTime` via `floorMod(safeTimeS, 1024)`; added zero-alloc bit-exact `Uint32Array` dedup for both `#paramsBuffer` and `#instanceBuffer` (`stats.lastUploadedBytes === 0` on steady-state / `reducedMotion` frames).

## Measurements & Verification
- `./node_modules/.bin/biome check packages/render/src/galactic-band/ packages/render/src/rim-meteors/`: **9 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/galactic-band/pass.test.ts src/rim-meteors/pass.test.ts src/frame/passes.test.ts`): **3/3 files, 13/13 PASS**
  - `galactic-band`: `packGalacticBandUniforms normalised = 309.4 ns/frame` (budget `< 0.05 ms/frame`)
  - `rim-meteors`: `packRimMeteorsInto normalised = 0.0100 ms/frame` (budget `< 0.05 ms/frame`)
- Real Apple Metal 3 Chromium WebGPU (`src/galactic-band/pass.browser.test.ts src/rim-meteors/pass.browser.test.ts`): **2/2 files, 6/6 PASS (`2.21 s`, `0` GPU validation errors)**
  - `galactic-band`: `1080p high warm frame CPU = 0.0230 ms/frame`, `1920x1080 GPU f16=true sw=false p50=0.2104 ms p95=1.5865 ms (cap=3 ms)`, `0`-px occluder bleed, `lastUploadedBytes === 0` under `reducedMotion`
  - `rim-meteors`: `1080p high GPU (f16=true, sw=false, drawn=3, calls=1): p50=0.0992 ms p95=0.0994 ms (n=16)`, `0`-px occluder bleed, `lastUploadedBytes === 0` under `reducedMotion`
