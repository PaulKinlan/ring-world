# 2026-12-10 — Severe Surface Squalls Bundle Hardening (`sand-devils` + `snow-squalls`)

- **Tool / Model:** `[antigravity gemini-4-neon]`
- **Branch:** `antigravity/feat-render-surface-squalls-bundle-158-polish`
- **Owned Scope:** `packages/render/src/sand-devils/**` and `packages/render/src/snow-squalls/**`

## What Changed

### 1. `packages/render/src/sand-devils/`
- **`placement.ts`:**
  - Exported overflow-safe `wrapSandDevilsAbsS(view, circumferenceM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `-0 -> 0`) replacing raw `absS(ctx.view)` and overflowing `ts0 * TILE_BASE_M + s` fallback.
  - Added `seedToBigInt(seed)` handling `bigint | number` seeds safely without `TypeError`, normalized trimmed mixed-case `'wrecked'` + boolean `wrecked === true`, guarded non-finite `absSM`/`camAbsS`/`camU`, normalized `-0 -> 0` in `wrapDeltaS`, and added `lastUploadedBytes` + `usedF16` to `SandDevilsPassStats`.
- **`sand-devils.wgsl`:**
  - Added `safeSandUnit` (guarded `inverseSqrt(max(len2, 1e-8))`, eliminating bare `normalize(...)` calls) and Metal-3 ordered hue-preserving `clampSandHdr(rgb, 1.6)` (`cap / max(peak, 1e-6)`, zero self-equality / zero `discard;`).
  - Zero-initialized `VsOut` with strictly per-instance offscreen `(2.0, 2.0, 0.0, 1.0)` VS cull (replacing uninitialized `z = 2.0` cull) + ordered finite bounds on `heightM`/`baseW`/`topW`/`vis`; sanitized `sunTint`/`timing.z`/traits before `sdf16` casts.
- **`pass.ts`:**
  - Exported `SAND_DEVILS_SHADER_F16_WGSL`.
  - Added `#initToken`-guarded `shader-f16 -> f32` + async-to-sync pipeline compile fallbacks and clean error-path teardown (`destroy()` when token matches).
  - Switched to `wrapSandDevilsAbsS`, fixed `reducedMotion` sun drift (`lightTimeS` uses `SAND_DEVILS_FROZEN_TIME_S` under `reducedMotion` and `ctx.view.timeS` otherwise), guarded `setRing` & `targets.internalWidth/Height`, and added zero-alloc bit-exact `Uint32Array` upload dedup on both `#paramsBuffer` and `#instanceBuffer` (`stats.lastUploadedBytes === 0` steady state).

### 2. `packages/render/src/snow-squalls/`
- **`placement.ts`:**
  - Exported overflow-safe `wrapSnowSquallsAbsS(pos, circumferenceM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `-0 -> 0`) replacing raw `absS(view)`.
  - Normalized trimmed lowercase generator IDs in `resolveSnowSquallsGeneratorId` and trimmed lowercase `'wrecked'` + boolean `wrecked === true` in `isWreckedRing`; guarded non-finite `worldSM`/`halfWidthM`, normalized `-0 -> 0` in `wrapDeltaS`/`animTimeS`, and froze `lightAtInto` under `reducedMotion` so advancing `timeS` never drifts sun elevation or invalidates uniform dedup.
- **`snow-squalls.wgsl`:**
  - Zero-initialized `VOut` with strictly per-instance offscreen `(2.0, 2.0, 0.0, 1.0)` VS cull on invalid `visFade`/`halfW`/`heightM`.
  - Sanitized `snowTint.rgb`/attributes before `sqf16` casts and replaced per-channel `min(...)` with Metal-3 ordered hue-preserving `clampSnowSquallsHdr(premulRgb, maxHdr)` (`cap / max(peak, 1e-6)`).
- **`pass.ts`:**
  - Added `#initToken`-guarded `shader-f16 -> f32` + async-to-sync compile fallbacks in `init()`.
  - Added zero-alloc bit-exact `Uint32Array` upload dedup on both `#uniformBuffer` and `#storageBuffer` (`lastUploadedBytes === 0` on steady-state frames).

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/sand-devils/ packages/render/src/snow-squalls/`: **8 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit` & `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- Node Vitest (`src/sand-devils/pass.test.ts src/snow-squalls/pass.test.ts src/frame/passes.test.ts`): **3/3 files, 15/15 PASS (`965 ms`; `sand-devils 0.0207 ms`, `snow-squalls 0.0036 ms/frame`)**
- Real Apple Metal 3 WebGPU (`--project chromium-isolated src/sand-devils/pass.browser.test.ts src/snow-squalls/pass.browser.test.ts`): **2/2 files, 6/6 PASS (`1.93 s`)**:
  - `[sand-devils] gpu.sand-devils 1080p high (f16=true, sw=false, drawn=62, calls=1): p50=0.0404 ms p95=0.0416 ms (n=16)`, `reducedMotion` `lastUploadedBytes === 0`
  - `gpu.snow-squalls 1080p high (f16=true, coalesced=true, squalls=64, cacheHit=true, probes=0, software=false): raw=0.0334 ms/frame, normalised=0.0334 ms/frame`, `reducedMotion` `lastUploadedBytes === 0`
