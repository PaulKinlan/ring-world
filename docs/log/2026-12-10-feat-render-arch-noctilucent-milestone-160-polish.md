# 2026-12-10 — Arch Optics & Polar Mesospheric Noctilucent Sky Bundle Hardening (`arch-optics` + `noctilucent`, Milestone PR #160)

- **Tool / Model:** `antigravity gemini-4-neon` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-arch-noctilucent-milestone-160-polish`
- **Scope (`11` files, `10 M` + `1 A`):**
  - `packages/render/src/arch-optics/{model.ts,arch-optics.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}`
  - `packages/render/src/noctilucent/{model.ts,noctilucent.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}`
  - `docs/log/2026-12-10-feat-render-arch-noctilucent-milestone-160-polish.md`

## What Changed

### 1. `packages/render/src/arch-optics/`
- **`model.ts`:**
  - Replaced negative-producing `safeTime % 86_400` with `floorMod(safeTime, 86_400)` and `-0 -> 0` normalization (`zeroNorm`) across `clamp` and `driftS`.
  - Guarded non-finite `edge0`/`edge1`/`x` in `smoothstep`.
- **`arch-optics.wgsl`:**
  - Added Metal-3 ordered finite helpers `aoIsFinite` (`v >= -1e30 && v <= 1e30`, zero `x == x`) and `aoSafeNonNeg`.
  - Moved `aoClampHdr(rgb: vec3<f32>, hdrCap: f32) -> vec3<f32>` to `f32` with finite non-negative sanitization and `cap / max(peak, 1e-6)` hue-preserving scaling.
  - Added upper finiteness bounds on `aoSafeNormalize` (`len2 <= 1e24`) and `tRing` (`tRing > 0.06 && tRing <= 1e6`), clamped `starCol32`/`ao.tint`/`atmoDensity`/`haze` before `aof16` casts, and clamped `exp(-nearAir * 0.45)` to `[-40.0, 0.0]`.
- **`pass.ts`:**
  - Added `#initToken`-guarded `shader-f16 -> f32` and async-to-sync (`createRenderPipelineAsync -> createRenderPipeline`) compile fallbacks with post-`createBuffer` cancellation guard and clean error-path teardown.
  - Fixed pre-`writeBuffer` coalescing & standalone guards: enabled `shared.hasReadOnlyDepth` coalescing alongside `shared.hasDepth`, checked `canCoalesce`/`hasStandalone`/`#layout` BEFORE `writeBuffer` (avoiding wasted GPU writes on missing `beginRenderPass` and allowing coalesced draws without standalone `colorView`/`depthView`/`encoder`).
  - Added `usedF16` alias getter and zero-alloc bit-exact `Uint32Array` uniform upload deduplication exposing `lastUploadedBytes` (`0` on steady-state `reducedMotion` frames).

### 2. `packages/render/src/noctilucent/`
- **`model.ts`:**
  - Exported overflow-safe `wrapNoctilucentAbsS(pos, circumferenceM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `-0 -> 0`) replacing raw `absS(view)` in `lightAtInto`.
  - Added `bigint | number` seed support in `seedPhase01`, replaced `safeTime % 3600` with `floorMod(safeTime, 3600)` + `-0 -> 0`, and froze `lightAtInto` time under `reducedMotion`.
- **`noctilucent.wgsl`:**
  - Added Metal-3 ordered finite helpers `nlcIsFinite` (`v >= -1e30 && v <= 1e30`, zero `x == x`) and `nlcSafeNonNeg`.
  - Moved `nlcClampHdr(rgb: vec3<f32>, hdrCap: f32) -> vec3<f32>` to `f32` with finite non-negative sanitization and `cap / max(peak, 1e-6)` hue-preserving scaling.
  - Guarded `len2` upper bound (`<= 1e18`), normalized `sunAz` safely with ordered `azLen2` check, and clamped `azAlign` and `energy`.
- **`pass.ts`:**
  - Added `#initToken`-guarded `shader-f16 -> f32` and async-to-sync compile fallbacks with clean error-path teardown.
  - Checked `hasShared`/`hasStandalone` BEFORE requiring standalone `colorView`/`depthView`/`encoder` (allowing coalesced draws without standalone views), guarded nullish `setRing`, added `usedF16` alias getter, and added zero-alloc bit-exact `Uint32Array` uniform upload deduplication exposing `lastUploadedBytes` (`0` on steady-state `reducedMotion` frames).

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/arch-optics packages/render/src/noctilucent`: **8 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/arch-optics/pass.test.ts src/noctilucent/pass.test.ts src/frame/passes.test.ts`): **3/3 files, 14/14 PASS (`959 ms`)**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/arch-optics/pass.browser.test.ts src/noctilucent/pass.browser.test.ts`): **2/2 files, 2/2 PASS (`2.10 s`, `0` GPU validation errors, `f16=true`, `sw=false`, `lastUploadedBytes === 0` steady state; `arch-optics 1080p = 0.0500 ms`, `noctilucent 1080p = 0.0400 ms`)**
