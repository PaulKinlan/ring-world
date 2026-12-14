---
date: 2026-12-10
topic: feat-render-spindrift-saltation-spray-polish
tool: antigravity previous model
branch: antigravity/feat-render-spindrift-saltation-spray-polish
---

# Alpine Spindrift, Dune Saltation & Cliff Spray Polish (PR #152)

## Summary

Hardened and polished three cohesive wind-driven surface plume render passes (`packages/render/src/alpine-spindrift/**`, `packages/render/src/dune-saltation/**`, and `packages/render/src/cliff-spray/**`) for Apple Metal 3 fast-math safety, large-coordinate overflow immunity, Option B `f16`/`f32` fallback parity, `#initToken` async init cancellation safety, and zero steady-state GPU buffer uploads:

1. **`alpine-spindrift/`** (`alpine-spindrift.wgsl`, `placement.ts`, `pass.ts`, `pass.test.ts`, `pass.browser.test.ts`):
   - `alpine-spindrift.wgsl`: offscreen `vec4<f32>(2.0, 2.0, 0.0, 1.0)` strictly per-instance VS cull (eliminating per-vertex triangle shear), Metal-3 ordered finite `asSafeNorm3`/`asSafeF16Scalar`/`asSafeF16Vec3` helpers, and hue-preserving `clampAlpineSpindriftHdr` (`safeCap / max(peak, 1e-6)`).
   - `placement.ts`: exported overflow-safe `wrapAlpineSpindriftAbsS` & `safeAlpineSpindriftDeltaS` (`TILE_BASE_M` + exact modular `mulModFinite`, finite at `ts0 = 1e305`, `-0 -> 0`), `isCappedCylinder`-guarded `alpineSpindriftOneillBandPairCount` (defaulted `'oneill-banded-v1' -> 3`, capped `<= 12`, open `ends: 'rim' -> 0`), trimmed lowercase `'wrecked'` skip, and negative-safe `floorMod(safeTime, 3600)`.
   - `pass.ts`: `#initToken`-guarded async-to-sync + `shader-f16 -> f32` compile fallback, bit-exact `Uint32Array` dedup on both uniform and storage buffers (`lastUploadedBytes === 0` in steady state).

2. **`dune-saltation/`** (`dune-saltation.wgsl`, `placement.ts`, `pass.ts`, `pass.test.ts`, `pass.browser.test.ts`):
   - `dune-saltation.wgsl`: offscreen `vec4<f32>(2.0, 2.0, 0.0, 1.0)` strictly per-instance VS cull, Metal-3 ordered finite `dsSafeNorm3`/`dsSafeF16Scalar`/`dsSafeF16Vec3` + `duneHgPhase` `g` clamp, and `f32` hue-preserving `clampDuneSaltationHdr` (`safeCap / max(peak, 1e-6)`).
   - `placement.ts`: exported overflow-safe `wrapDuneSaltationAbsS` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `-0 -> 0`), `isCappedCylinder`-guarded zero-alloc `duneSaltationOneillBandPairCount` (defaulted `'oneill-banded-v1' -> 3`, capped `<= 12`, open `ends: 'rim' -> 0`), trimmed lowercase `'wrecked'`, null-safe `ring.star?.colorRGB`, and negative-safe `floorMod(safeTime, 3600)`.
   - `pass.ts`: exported `DUNE_SALTATION_SHADER_F16_WGSL`, `#initToken`-guarded async-to-sync + `shader-f16 -> f32` fallback, bit-exact `Uint32Array` dedup on both uniform and storage buffers (`lastUploadedBytes === 0` in steady state).

3. **`cliff-spray/`** (`cliff-spray.wgsl`, `placement.ts`, `pass.ts`, `pass.test.ts`, `pass.browser.test.ts`):
   - `cliff-spray.wgsl`: offscreen `vec4<f32>(2.0, 2.0, 0.0, 1.0)` strictly per-instance VS cull (was `z = 2.0`), Metal-3 ordered finite `csSafeNorm3`/`csSafeF16Scalar`/`csSafeF16Vec3`, and `f32` hue-preserving `clampCliffSprayHdr` (`safeCap / max(peak, 1e-6)`).
   - `placement.ts`: added `lastUploadedBytes` to `CliffSprayPassStats`, exported overflow-safe `wrapCliffSprayAbsS` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `-0 -> 0`) and `isCappedCylinder`-guarded zero-alloc `cliffSprayOneillBandPairCount` (defaulted `'oneill-banded-v1' -> 3`, capped `<= 12`, open `ends: 'rim' -> 0`), trimmed lowercase `'wrecked'`, null-safe `atmosphere`/`oceanFraction`/`ring.seed`.
   - `pass.ts`: exported `CLIFF_SPRAY_SHADER_F16_WGSL` & `usingF16`, `#initToken`-guarded async-to-sync + `shader-f16 -> f32` fallback + post-`createBuffer` abort guard, `hasReadOnlyDepth` coalescing support, negative-safe `floorMod(safeTimeS, 3600)`, and bit-exact `Uint32Array` dedup on both uniform and storage buffers (`stats.lastUploadedBytes === 0` in steady state).

## Checks & Measurements

- `./node_modules/.bin/biome check packages/render/src/alpine-spindrift/ packages/render/src/dune-saltation/ packages/render/src/cliff-spray/`: **12 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/{alpine-spindrift,dune-saltation,cliff-spray}/pass.test.ts src/frame/passes.test.ts`): **4/4 files, 21/21 PASS** (`1.25 s`; `cliff-spray warm pack 0.0222 ms`, `dune-saltation warm pack 0.0118 ms`)
- **Real Apple Metal 3 Chromium WebGPU** (`--project chromium-isolated src/{alpine-spindrift,dune-saltation,cliff-spray}/pass.browser.test.ts`): **3/3 files, 7/7 PASS** (`2.07 s`, `0` GPU validation errors, `f16=true`, `software=false`, `lastUploadedBytes === 0` steady state; `cliff-spray 1080p p50=0.2384 ms p95=0.2457 ms`, `alpine-spindrift 1080p warm CPU=0.065 ms`, `dune-saltation 1080p warm encode=0.080 ms`)
