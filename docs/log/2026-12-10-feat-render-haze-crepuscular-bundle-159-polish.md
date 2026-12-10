# 2026-12-10 — Atmospheric Haze & Crepuscular Light Bundle Hardening (`valley-mist` + `sun-shafts`, PR #159)

- **Tool / Model:** `antigravity gemini-4-neon` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-haze-crepuscular-bundle-159-polish`
- **Scope (`11` files, `10 M` + `1 A`):**
  - `packages/render/src/valley-mist/{model.ts,valley-mist.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}`
  - `packages/render/src/sun-shafts/{model.ts,sun-shafts.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}`
  - `docs/log/2026-12-10-feat-render-haze-crepuscular-bundle-159-polish.md`

## What Changed

### 1. `packages/render/src/valley-mist/`
- **`model.ts`:**
  - Exported overflow-safe `wrapValleyMistAbsS(pos, circumferenceM)` using modular `TILE_BASE_M` multiplication (finite at `ts0 = 1e305`, `-0 -> 0`) and replaced raw `absS(pos) / circ` in `isValleyMistOnOneillWindow`.
  - Widened `isValleyMistOnOneillWindow` and `shouldSkipValleyMist` input types to carry optional `generator`, supporting defaulted O'Neill Option B cylinders (`ends: 'caps'`, `bands: undefined`, `generator: 'oneill-banded-v1'`).
  - Hardened `packValleyMistUniforms` with optional-safe RGB/sunDir reads, `[0, 4]` star/tint clamps, finite `smoothstepVM`, and `-0 -> 0` normalization.
- **`valley-mist.wgsl`:**
  - Added Metal-3 ordered finite helpers `vmIsFinite` (`v >= -1e30 && v <= 1e30`, zero `x == x`) and `vmSafeNonNeg`.
  - Moved `vmClampHdr(rgb: vec3<f32>) -> vec3<f32>` to `f32` with finite non-negative sanitization and `VM_HDR_CAP / max(peak, 1e-6)` hue-preserving scaling.
  - Guarded `clipPos.w` (`if (!(abs(clipPos.w) > 1e-6))`) before perspective divide and `dist2` (`if (!(dist2 > 64.0 && dist2 <= 1e24))`) to prevent NaN/Inf propagation.
  - Clamped `exp`/`exp2` exponents to `[-80.0, 0.0]`, clamped `avgExp` to `[0.0, 1.0]`, sanitized `sun0.xyz` with guarded `inverseSqrt`, and kept `vmVnoise2`/`vmFbm2`/`vmHgPhase` in `shader-f16`.
- **`pass.ts`:**
  - Added `#initToken`-guarded `shader-f16 -> f32` and async-to-sync (`createRenderPipelineAsync -> createRenderPipeline`) compile fallbacks with clean error-path teardown.
  - Added zero-alloc bit-exact `Uint32Array` uniform upload deduplication and exposed `lastUploadedBytes` (`0` on steady-state frames).
  - Checked `sharedColorPass` coalescing before requiring standalone `colorView`/`encoder` (allowing read-only/color-only coalesced draws without standalone views), guarded zero-viewport before packing/uploading, null-guarded `setRing`, used `wrapValleyMistAbsS`, and froze `lightAtInto` to `ctx.view.timeS` under `reducedMotion`.

### 2. `packages/render/src/sun-shafts/`
- **`model.ts`:**
  - Exported overflow-safe `wrapSunShaftsAbsS(pos, circumferenceM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `-0 -> 0`) and replaced raw `absS(view)` in `packSunShaftsInto`.
  - Guarded non-finite `widthM`/`timeS` and normalized `-0 -> 0` across all 16 packed uniform floats.
- **`sun-shafts.wgsl`:**
  - Replaced per-channel `f16` clamping (`min(svec3(ss.tint.xyz) * scalar, svec3(maxRad))`) with Metal-3 ordered finite hue-preserving `clampSunShaftsHdr(rgb: vec3<f32>, cap: f32)` in `f32`.
  - Guarded `strength`, `in.ray`, `ss.sunDir.xyz`, `toSunLen2`, `densityScale`, `decayF`, `jitterPhase`, and `tMax` (`if (!(tMax >= 0.0))`) against NaN/Inf.
- **`pass.ts`:**
  - Exported `SUN_SHAFTS_SHADER_F16_WGSL` and getters `usedF16`, `usingF16`, and `reducedMotion`.
  - Added `#initToken`-guarded `shader-f16 -> f32` compile fallback and post-`createBuffer` cancellation cleanup.
  - Added zero-alloc bit-exact `Uint32Array` uniform upload deduplication and exposed `lastUploadedBytes` (`0` on steady-state `reducedMotion` frames).
  - Checked `canCoalesce` / `hasStandalone` BEFORE `writeBuffer` (fixing pre-crash `writeBuffer` when `beginRenderPass` is missing and enabling coalesced `sharedColorPass` draws without standalone `colorView`/`encoder`), and froze `lightAtInto` to `ctx.view.timeS` under `reducedMotion`.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/valley-mist packages/render/src/sun-shafts`: **9 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/valley-mist/pass.test.ts src/sun-shafts/pass.test.ts src/frame/passes.test.ts`): **3/3 files, 14/14 PASS (`1.63 s`; `valley-mist` CPU pack `174 ns/frame`)**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/valley-mist/pass.browser.test.ts src/sun-shafts/pass.browser.test.ts`): **2/2 files, 3/3 PASS (`2.06 s`, `0` GPU validation errors, `f16=true`, `sw=false`, `lastUploadedBytes === 0` steady state; `valley-mist 1080p high cpuP50=0.0100 ms`, `sun-shafts 1080p warm frame CPU 0.050 ms`)**
