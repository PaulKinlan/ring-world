# 2026-12-10 — Polar Sea-Ice Flotilla Bundle Hardening (`brash-ice` + `iceberg-drift`)

- **Tool / Model:** `[antigravity gemini-4-neon]`
- **Branch:** `antigravity/feat-render-polar-ice-bundle-156-polish`
- **Owned Scope:** `packages/render/src/brash-ice/**` and `packages/render/src/iceberg-drift/**`

## What Changed

### 1. `packages/render/src/brash-ice/`
- **`placement.ts`:**
  - Exported overflow-safe `wrapBrashIceAbsS(view, circumferenceM)` using modular `TILE_BASE_M` arithmetic (finite at `ts0 = 1e305`, normalizes `-0 -> 0`).
  - Normalized `ring.generator` and `ring.star.starClass` via trimmed lowercase matching; normalized `ring.condition === 'wrecked'` (trimmed mixed-case) plus boolean `wrecked === true` in both `brashIceSkipReason` and `packBrashIceInto`.
  - Guarded non-finite `absSM`/`halfSpanM` in `isBrashIceInOneillWindow`, non-finite `camS`/`camU`/`camH`/`circumferenceM`/`widthM`/`options` in `packBrashIceInto`, and undersized `out` buffers (`outCapacity <= 0` returns `0` cleanly instead of clamping `maxInstances` up to `1`).
  - Added `lastUploadedBytes: number` to `BrashIcePassStats`.
- **`brash-ice.wgsl`:**
  - Replaced `z = 2.0` cull with offscreen `(2.0, 2.0, 0.0, 1.0)` vertex cull + ordered finite bounds on `alphaScale` and `posSpan.w`.
  - Sanitized `u.skyStar.yzw`, `inst.shape.w`, `alphaScale`, `snowBrightness`, and `pancakeRim` before `f16` (`bif16`/`bivec3`/`bivec4`) casts.
  - Replaced per-channel `min(rawRgb, bivec3(cap))` with Metal-3 ordered hue-preserving `clampBrashIceHdr(rgb, maxHdr)` (`cap / max(peak, 1e-6)`, zero self-equality / zero `discard;`).
- **`pass.ts`:**
  - Exported `BRASH_ICE_SHADER_F16_WGSL`.
  - Added `#initToken`-guarded `shader-f16 -> f32` and async-to-sync pipeline compile fallbacks plus clean resource teardown on compile error.
  - Relaxed coalesced encode guard so `sharedColorPass` (`hasDepth || hasReadOnlyDepth`) works even when standalone `colorView`/`depthView`/`encoder` are omitted.
  - Switched `encode()` to `wrapBrashIceAbsS`, negative-safe `floorMod(ctx.timeS, 3600)` (`-0 -> 0`), nullish/non-object `setRing` guard, and finite `lightSample`/`radiusM` guards.
  - Added zero-allocation bit-exact `Uint32Array` upload deduplication on both `#uniformBuffer` and `#instanceBuffer` (`stats.lastUploadedBytes === 0` on steady-state frames such as `reducedMotion`).

### 2. `packages/render/src/iceberg-drift/`
- **`placement.ts`:**
  - Exported overflow-safe `wrapIcebergDriftAbsS(view, circumferenceM)` (finite at `ts0 = 1e305`, `-0 -> 0`) and used it in `packIcebergDriftInto` and `pass.ts`.
  - Normalized trimmed mixed-case `'wrecked'` and boolean `wrecked === true` in `icebergDriftSkipReason`.
  - Guarded non-finite `absSCoord`/`radiusM`/`lum`/`spawnChance` and wrapped `isOneillWindowStrip` margin offsets via `floorMod(..., 1)`.
  - Added `lastUploadedBytes: number` to `IcebergDriftPassStats`.
- **`iceberg-drift.wgsl`:**
  - Added `safeIcebergUnit` (guarded `inverseSqrt(max(len2, 1e-8))`, eliminating bare `normalize(...)` calls) and Metal-3 ordered hue-preserving `clampIcebergHdr` (`cap / max(peak, 1e-6)`).
  - Zero-initialized `VOut` with offscreen `(2.0, 2.0, 0.0, 1.0)` vertex culls on invalid `baseR`/`freeboard`/`farFade`; gated swell motion via `ib.params.w` (`motionScale`, avoiding unintended `timeS % 3600 === 0` snap while preserving exact `0` motion under `reducedMotion`); sanitized color uniforms and `baseRgb` before `ibf16` casts.
- **`pass.ts`:**
  - Exported `ICEBERG_DRIFT_SHADER_F16_WGSL`.
  - Added `#initToken`-guarded `shader-f16 -> f32` + async-to-sync compile fallbacks, post-pipeline token abort guard before buffer allocation, and clean error-path teardown.
  - Moved `canCoalesce` (`hasDepth || hasReadOnlyDepth`) and `hasStandalone` checks before packing and `writeBuffer` (fixing wasted buffer writes when standalone views/encoder were missing).
  - Switched to `wrapIcebergDriftAbsS`, negative-safe `floorMod(rawTimeS, 3600)` + `motionScale`, guarded `setRing`, and zero-allocation bit-exact `Uint32Array` upload deduplication on both `#uniformBuffer` and `#storageBuffer` (`stats.lastUploadedBytes === 0` on steady-state frames).

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/brash-ice/ packages/render/src/iceberg-drift/`: **8 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit` & `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- Node Vitest (`src/brash-ice/pass.test.ts src/iceberg-drift/pass.test.ts src/frame/passes.test.ts`): **3/3 files, 15/15 PASS** (`brash-ice` warm pack `0.0150 ms/frame` vs `0.20 ms` budget; `iceberg-drift` warm pack `0.0087 ms/frame` vs `0.05 ms` budget)
- Real Apple Metal 3 WebGPU (`--project chromium-isolated src/brash-ice/pass.browser.test.ts src/iceberg-drift/pass.browser.test.ts`): **2/2 files, 4/4 PASS (`1.87 s`)**:
  - `gpu.brash-ice 1080p high (f16=true, sw=false, drawn=80, calls=1): p50 = 0.1535 ms, p95 = 0.1727 ms (n=6)`, `reducedMotion` steady-state `lastUploadedBytes === 0`
  - `gpu.iceberg-drift 1080p high (f16=true, sw=false, bergs=64, calls=1): p50 = 0.1724 ms, p95 = 0.2257 ms (n=6)`, `reducedMotion` steady-state `lastUploadedBytes === 0`
