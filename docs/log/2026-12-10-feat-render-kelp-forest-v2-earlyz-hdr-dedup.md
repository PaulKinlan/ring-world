# Log: Kelp Forest Pass v2 Polish — Early-Z Cutoff, Metal 3 NaN-Safe HDR Cap, Overflow-Safe Wrap & 0-Byte Dedup (`?flags=kelp-forest`, order `282`)

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-kelp-forest-polish`
- **Scope:** `packages/render/src/kelp-forest/{kelp-forest.wgsl,placement.ts,pass.ts,pass.test.ts,pass.browser.test.ts}`

## What Changed

1. **`kelp-forest.wgsl`:**
   - Replaced all 4 Early-Z-breaking `discard` statements (`distFade <= 0.01`, canopy `r >= 1.0`, canopy `alpha <= 0.008`, ribbon `alpha <= 0.008`) with premultiplied `return vec4<f32>(0.0);` under `depthWriteEnabled: false` (`one / one-minus-src-alpha`), and added a vertex-stage `farFade <= 0.01` degenerate-quad cull with zero-initialized varyings.
   - Upgraded `kfClampHdr(rgb)` to Metal-3-fast-math-safe ordered-comparison `f32` (`(rgb >= 0) & (rgb <= 1e20)` mapping `NaN`/negative to `0` and `> 1e20`/`+Inf` to `KF_HDR_CAP = 2.4` before hue-preserving scaling) and clamped uniform colors to `[0, 16]`.
2. **`placement.ts`:**
   - Exported overflow-safe modular `wrapKelpAbsS(pos, circM)` (using `TILE_BASE_M`, finite even at `ts0 = 1e305`) and wired it into `isKelpPosInOneillWindow` and `packKelpForestInto`.
   - Normalized `ring.generator` (trimmed lowercase) in `kelpForestOneillBandPairCount`, fixed non-finite `camH` in `kelpForestSkipReason` to fast-skip as `'high-altitude'`, and added `lastUploadedBytes` to `KelpForestPassStats`.
3. **`pass.ts`:**
   - Hardened `init()` with `.catch` sync `createRenderPipeline` fallback, `shader-f16 -> f32` pipeline compilation fallback, and prebuilt `KELP_FOREST_SHADER_F16_WGSL` / `KELP_FOREST_SHADER_WGSL`.
   - Froze `lightAtInto` under `reducedMotion`, wrapped live `animTimeS` via `floorMod(rawTimeS, 8192)` (preserving exact `0` only for frozen/zero time), and added zero-alloc `#uploadedUniforms` + `#uploadedStorage` deduplication (`lastUploadedBytes === 0` steady state, reset cleanly in `init()`/`destroy()`).
4. **`pass.test.ts` & `pass.browser.test.ts`:**
   - Added regression coverage for zero `discard` statements in WGSL, `wrapKelpAbsS` overflow safety at `ts0 = 1e305`, `NaN` `camH` fast-skip, trimmed/uppercase `oneill-banded-v1` normalization, `f16 -> f32` fallback, and `lastUploadedBytes === 0` steady-state deduplication on Node and real Apple Metal 3 WebGPU.

## Verification

- `./node_modules/.bin/biome check packages/render/src/kelp-forest/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/kelp-forest/pass.test.ts src/frame/passes.test.ts`): **2/2 files, 9/9 PASS (`0.0153 ms/frame` warm pack vs `< 0.05 ms` budget)**
- Real Apple Metal 3 Chromium WebGPU (`src/kelp-forest/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`197 ms`, `gpu.kelp-forest 1080p high (f16=true, sw=false, clusters=96, calls=1): p50 = 0.0795 ms, p95 = 0.1135 ms (n=6)`, `0` GPU validation errors)**
