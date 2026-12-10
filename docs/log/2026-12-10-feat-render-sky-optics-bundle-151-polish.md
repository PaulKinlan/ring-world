# 2026-12-10 — PR #151 Solar Reflection Optics Bundle Polish (`cloud-glory` + `sun-glitter`)

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Branch:** `antigravity/feat-render-sky-optics-bundle-151-polish`
- **Scope:** Strictly `packages/render/src/cloud-glory/{model.ts,cloud-glory.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` and `packages/render/src/sun-glitter/{placement.ts,sun-glitter.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log.

## Summary of Fixes

### 1. `packages/render/src/cloud-glory/**` (`?flags=cloud-glory`, order `344`)
- **`model.ts`:** Exported overflow-safe `wrapCloudGloryAbsS(pos, circM)` (`TILE_BASE_M` modular fallback finite at `ts0 = 1e305`, `-0 -> 0`) replacing `absS(view)` in `packCloudGloryUniformsInto`; guarded non-finite `view.u` before `lightAtInto`; wrapped `animTimeS` via `floorMod(safeTime, 3600)` (never negative).
- **`cloud-glory.wgsl`:** Added Metal-3-`-ffast-math`-safe ordered-comparison `f32` hue-preserving `clampCloudGloryHdr(rgb, cg.sunTint.w)` (zero self-equality, zero `discard;`/`pow()`/derivatives), replacing channel-wise `min` desaturation on concentric B->G->R Mie diffraction rings; upgraded `sceneDepth`, `len2`, `outerEnv`, `strength`, and `sunTint.rgb` to ordered finite checks before `f16` conversion.
- **`pass.ts`:** Exported `CLOUD_GLORY_SHADER_F16_WGSL`; added generation-guarded `shader-f16 -> f32` compile fallback, async-to-sync pipeline creation fallback, and post-`createBuffer` `#initToken` cancellation guard; moved coalescing (`sharedColorPass` + `sharedPipe`), `#layout`, and standalone target checks before packing or `writeBuffer`; added zero-alloc bit-exact `Uint32Array` uniform upload dedup (`lastUploadedBytes === 0` steady-state / `reducedMotion`, reset cleanly in `init()`/`encode()`/`destroy()`).

### 2. `packages/render/src/sun-glitter/**` (`?flags=sun-glitter`, order `289`)
- **`placement.ts`:** Exported overflow-safe `wrapSunGlitterAbsS(pos, circM)` (`TILE_BASE_M` modular fallback finite at `ts0 = 1e305`, `-0 -> 0`) replacing `absS(view)` so `wrappedCamS` and `cellS` stay finite at extreme tile indices; normalized trimmed lowercase `'wrecked'` across `computeSunGlitterStrength` and `packSunGlitterInto`; wrapped `animTimeS` via `floorMod(safeTime, 3600)`.
- **`sun-glitter.wgsl`:** Added per-instance ordered-range finite vertex cull on `weight` and `strength` (returning `vec4<f32>(2.0, 2.0, 0.0, 1.0)` with zeroed `VOut`) and pre-`f16` clamping; upgraded fragment `r2`, `env`, `intensity`, `drift`, and `sunTint.rgb` checks to Metal-3-fast-math-safe ordered finite bounds; added hue-preserving `clampSunGlitterHdr(rgb, sg.params.z)` (zero self-equality, zero `discard;`/`pow()`/derivatives) replacing channel-wise `min`.
- **`pass.ts`:** Exported `SUN_GLITTER_SHADER_F16_WGSL`; added generation-guarded `shader-f16 -> f32` compile fallback and async-to-sync pipeline fallback; added zero-alloc bit-exact `Uint32Array` upload dedup for BOTH `#uniformBuffer` and `#storageBuffer` (`lastUploadedBytes === 0` steady-state / `reducedMotion`, reset cleanly in `init()`/`encode()`/`destroy()`).

## Measurements & Verification
- `./node_modules/.bin/biome check packages/render/src/cloud-glory/ packages/render/src/sun-glitter/`: **8 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/cloud-glory/pass.test.ts src/sun-glitter/pass.test.ts src/frame/passes.test.ts`): **3/3 files, 9/9 PASS**
- Real Apple Metal 3 Chromium WebGPU (`src/cloud-glory/pass.browser.test.ts src/sun-glitter/pass.browser.test.ts`): **2/2 files, 2/2 PASS (`2.35 s`, `0` GPU validation errors)**
  - `cloud-glory`: `1080p high warm frame CPU = 0.085 ms, f16 = true, strength = 0.94`, `0`-px sky bleed, `lastUploadedBytes === 0` under `reducedMotion`
  - `sun-glitter`: `1080p high warm frame CPU = 0.095 ms (f16 = true, patches = 112, cacheHit = true, sw = false, cap = 5 ms)`, `0`-px occluder bleed, `lastUploadedBytes === 0` under `reducedMotion`
