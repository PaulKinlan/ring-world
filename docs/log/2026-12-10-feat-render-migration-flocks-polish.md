# Log: Migration Flocks Pass Polish (`?flags=migration-flocks`, order `312`)

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-migration-flocks-polish`
- **Scope:** `packages/render/src/migration-flocks/{types.ts,model.ts,migration-flocks.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}`

## What Changed

1. **`types.ts` & `model.ts`:**
   - Exported `migrationFlocksOneillBandPairCount(ring)` (matching `windowBandPairCount` for explicit even/odd `bands >= 2` capped `<= 12`, and normalizing defaulted/non-finite capped trimmed lowercase `oneill-banded-v1` -> `3` pairs, Option A `bands < 2` / open `'rim'` -> `0`), overflow-safe `wrapMigrationFlocksAbsS(pos, circM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`), and `isMigrationFlockPosInOneillWindow`.
   - Wired `migrationFlocksOneillBandPairCount(ring)` into BOTH `packMigrationFlocksWasm` AND TS fallback so defaulted O'Neill Option B cylinders exclude glass-bay thermal updrafts on both code paths; guarded non-finite `camH`/`camS`/`camU`; added `lastUploadedBytes` to `MigrationFlocksPassStats`.
2. **`migration-flocks.wgsl`:**
   - Replaced Early-Z-breaking `discard` (`distFade <= 0.005`) with premultiplied `return vec4<f32>(0.0);` under `depthWriteEnabled: false` (`one / one-minus-src-alpha`), and added a vertex-stage ordered-range `!(rawDistFade > 0.005) || !(rawDistFade <= 1e20)` cull with zero-initialized `VsOut`.
   - Replaced all 4 bare `normalize(...)` calls with length-guarded `v / max(1e-5, length(v))`.
   - Added `const MF_HDR_CAP: f32 = 0.7;` + Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampMigrationFlocksHdr(rgbIn, capIn)` (`(rgbIn >= 0) & (rgbIn <= 1e20)` mapping `NaN`/neg -> `0`, `> 1e20`/`+Inf` -> `MF_HDR_CAP`), and sanitized `u.starCam.xyz` / `u.haze.xyz` with ordered range guards before clamping.
3. **`pass.ts`:**
   - Fixed the coalesced-pass guard to evaluate `canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth))` before requiring standalone targets/encoder, allowing coalesced-only frames without `colorView`/`depthView`/`encoder`.
   - Hardened `init()` with `.catch` sync fallback, `shader-f16 -> f32` compile fallback, prebuilt `MIGRATION_FLOCKS_SHADER_F16_WGSL` / `MIGRATION_FLOCKS_SHADER_WGSL`, and exported `deviceHasShaderF16`.
   - Froze `lightAtInto` under `reducedMotion`, wrapped live `animTimeS` via `floorMod(ctx.timeS, 3600)`, used `wrapMigrationFlocksAbsS`, and added zero-alloc `#uploadedUniforms` + `#uploadedInstances` deduplication (`lastUploadedBytes === 0` steady state, reset in `init()`/`destroy()`/`#recordSkip()`).
4. **`pass.test.ts` & `pass.browser.test.ts`:**
   - Added regression coverage for zero `discard`, zero bare `normalize(`, zero `x == x`, `clampMigrationFlocksHdr`, defaulted `oneill-banded-v1` Option B exclusion, `ts0 = 1e305` wrap safety, coalesced-only `hasReadOnlyDepth`, `f16 -> f32` fallback, and `lastUploadedBytes === 0` steady state on Node and real Apple Metal 3 WebGPU.

## Verification

- `./node_modules/.bin/biome check packages/render/src/migration-flocks/`: **9 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/migration-flocks/ src/frame/passes.test.ts`): **3/3 files, 11/11 PASS (`packMigrationFlocksInto = 0.0023 ms`, `WASM = 2.351 us vs TS = 6.327 us (2.69x)`)**
- Real Apple Metal 3 Chromium WebGPU (`src/migration-flocks/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`181 ms`, `gpu.migration-flocks 1080p high (f16=true, sw=false, birds=98, skeins=5, thermals=3, calls=1): p50 = 0.1029 ms, p95 = 0.1029 ms (n=6)`, `0` GPU validation errors)**
