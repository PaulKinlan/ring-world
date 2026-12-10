# Log: Canopy Mist Pass v2 Polish — Early-Z Cutoff, Metal 3 NaN-Safe HDR Cap, Overflow-Safe Wrap & 0-Byte Dedup (`?flags=canopy-mist`, order `318`)

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-canopy-mist-v2-polish`
- **Scope:** `packages/render/src/canopy-mist/{canopy-mist.wgsl,placement.ts,pass.ts,pass.test.ts,pass.browser.test.ts}`

## What Changed

1. **`canopy-mist.wgsl`:**
   - Replaced all 3 Early-Z-breaking `discard` statements (`density <= 0.005`, `env <= 0.004`, `alpha <= 0.004`) with premultiplied `return vec4<f32>(0.0);` under `depthWriteEnabled: false` (`one / one-minus-src-alpha`), and added a vertex-stage ordered-range `!(densVis > 0.005) || !(densVis <= 1e20)` cull with zero-initialized `VOut`.
   - Upgraded `cmClampHdr(rgb)` to Metal-3-fast-math-safe ordered-comparison `f32` (`(rgb >= 0) & (rgb <= 1e20)` mapping `NaN`/neg -> `0`, `> 1e20`/`+Inf` -> `CM_HDR_CAP = 2.4`, hue-preserving scale) and sanitized `cm.shadeColor.rgb` / `cm.litColor.rgb` before clamping `[0, 16]`.
2. **`placement.ts`:**
   - Exported overflow-safe modular `wrapCanopyMistAbsS(pos, circM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`) wired into `isCanopyMistPosInOneillWindow` and `packCanopyMistInto`.
   - Normalized trimmed lowercase `ring.generator` in `canopyMistOneillBandPairCount`, fixed non-finite `camH` in `canopyMistSkipReason` (`'high-altitude'`), and added `lastUploadedBytes` to `CanopyMistPassStats`.
3. **`pass.ts`:**
   - Moved `canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth))` + standalone target/encoder (`colorView`/`depthView`/`beginRenderPass`) + `!ctx?.view || !ctx.frameUniforms` checks to the top of `encode()` before probing or `writeBuffer`.
   - Hardened `init()` with `.catch` sync + `shader-f16 -> f32` pipeline fallback using prebuilt `CANOPY_MIST_SHADER_F16_WGSL` / `CANOPY_MIST_SHADER_WGSL`.
   - Froze `lightAtInto` under `reducedMotion`, wrapped live `animTimeS` via `floorMod(rawTimeS, 8192)`, and added zero-alloc `#uploadedUniforms` + `#uploadedStorage` deduplication (`lastUploadedBytes === 0` steady state, reset in `init()`/`destroy()`/`#recordSkip()`).
4. **`pass.test.ts` & `pass.browser.test.ts`:**
   - Added regression coverage for zero `discard`, zero `x == x`, `wrapCanopyMistAbsS` at `ts0 = 1e305`, `NaN` `camH` skip, trimmed/uppercase `oneill-banded-v1`, `hasReadOnlyDepth` coalescing without standalone targets, `f16 -> f32` fallback, and `lastUploadedBytes === 0` steady state on Node and real Apple Metal 3 WebGPU.

## Verification

- `./node_modules/.bin/biome check packages/render/src/canopy-mist/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/canopy-mist/pass.test.ts src/frame/passes.test.ts`): **2/2 files, 8/8 PASS (`CPU warm pack = 0.0110 ms/frame` vs `< 0.05 ms` budget)**
- Real Apple Metal 3 Chromium WebGPU (`src/canopy-mist/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`179 ms`, `gpu.canopy-mist 1080p high (f16=true, sw=false, wisps=48, calls=1): p50 = 0.0631 ms, p95 = 0.5302 ms (n=6)`, `0` GPU validation errors)**
