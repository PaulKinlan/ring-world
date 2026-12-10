# 2026-12-10 — Sky-Optics Bundle #2 Polish (`parhelic-circle/`, `tangent-halo/`, `fog-bow/`)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`, PR `#146`, cohesive 3-pass sky-optics bundle per CI-queue pacing guidance)
**Branch:** `antigravity/feat-render-sky-optics-bundle2-polish`
**Scope (`16` files: `15 M` + `1 A`):**
- `packages/render/src/parhelic-circle/{parhelic-circle.wgsl,model.ts,pass.ts,pass.test.ts,pass.browser.test.ts}`
- `packages/render/src/tangent-halo/{tangent-halo.wgsl,model.ts,pass.ts,pass.test.ts,pass.browser.test.ts}`
- `packages/render/src/fog-bow/{fog-bow.wgsl,model.ts,pass.ts,pass.test.ts,pass.browser.test.ts}`
- `docs/log/2026-12-10-feat-render-sky-optics-bundle2-polish.md`

## What Changed

### 1. `packages/render/src/parhelic-circle/**` (`?flags=parhelic-circle`, order `380`)
- **`parhelic-circle.wgsl`:** Switched VS missing-depth clip-reject from `z = 2.0` to `vec4<f32>(select(x, 2.0, depthTexMissing), select(y, 2.0, depthTexMissing), 0.0, 1.0)`; upgraded `len2` and `horizLen2` checks to Metal-3 ordered finite bounds (`(len2 > 1e-8) && (len2 <= 1e20)`); replaced per-channel `min` with Metal-3-safe ordered-comparison `f32` hue-preserving `clampParhelicCircleHdr(rawRgb, hdrCap)` (zero self-equality).
- **`model.ts`:** Exported overflow-safe `wrapParhelicCircleAbsS(pos, circM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`); froze `lightAtInto` time under `reducedMotion`; bounded live `animTimeS` via `floorMod(safeTime, 3_600)`.
- **`pass.ts`:** Exported `PARHELIC_CIRCLE_SHADER_F16_WGSL`; added generation-guarded async-to-sync + `shader-f16 -> f32` compile fallback in `init()`; resolved `shared`/`sharedPipe` and `!this.#layout` before requiring standalone `ctx.colorView`/`ctx.encoder`/`beginRenderPass` or calling `writeBuffer`; added zero-alloc bit-exact `Uint32Array` uniform upload dedup + `lastUploadedBytes` (`0` steady state under `reducedMotion`).

### 2. `packages/render/src/tangent-halo/**` (`?flags=tangent-halo`, order `394`)
- **`tangent-halo.wgsl`:** Switched VS missing-depth clip-reject from `z = 2.0` to `vec4<f32>(select(p.x, 2.0, depthTexMissing), select(p.y, 2.0, depthTexMissing), 0.0, 1.0)`; replaced bare `normalize(...)` in `fs_main` with ordered length-guarded `rayLenSq > 1e-10 && rayLenSq <= 1e20` + `inverseSqrt(rayLenSq)`; replaced per-channel `min(max(...))` with Metal-3-safe ordered `f32` hue-preserving `clampTangentHaloHdr(combined, maxHdr)`.
- **`model.ts`:** Exported `tangentHaloOneillBandPairCount(ring)` (even/odd `bands >= 2` capped `<= 12` + defaulted/non-finite trimmed lowercase `'oneill-banded-v1'` -> `3` pairs, Option A / open -> `0`) and overflow-safe `wrapTangentHaloAbsS(pos, circM)`; froze `lightAtInto` time under `effectiveReducedMotion`.
- **`pass.ts`:** Added generation-guarded async-to-sync + `shader-f16 -> f32` compile fallback in `init()`; resolved `shared`/`sharedPipe` and `!this.#layout` before requiring standalone `ctx.colorView`/`ctx.encoder`/`beginRenderPass` or calling `writeBuffer`; added zero-alloc bit-exact `Uint32Array` uniform upload dedup + `lastUploadedBytes` (`0` steady state under `reducedMotion`).

### 3. `packages/render/src/fog-bow/**` (`?flags=fog-bow`, order `357`)
- **`fog-bow.wgsl`:** Replaced bare `normalize(cross(refV, a))` in VS with length-guarded `t1Len2 > 1e-10` + `inverseSqrt`; upgraded `strength` and `dirLen2` checks to Metal-3 ordered finite bounds; replaced per-channel `min(...)` with Metal-3-safe ordered `f32` hue-preserving `clampFogBowHdr(scaled, maxHdr)`.
- **`model.ts`:** Exported overflow-safe `wrapFogBowAbsS(pos, circM)`; froze `lightAtInto` time under `reducedMotion`.
- **`pass.ts`:** Added generation-guarded async-to-sync + `shader-f16 -> f32` compile fallback in `init()`; resolved `shared`/`sharedPipe` and `!this.#layout` before requiring standalone `ctx.colorView`/`ctx.encoder`/`beginRenderPass` or calling `writeBuffer`; added zero-alloc bit-exact `Uint32Array` uniform upload dedup + `lastUploadedBytes` (`0` steady state under `reducedMotion`).

## Verification & Measurements
- `./node_modules/.bin/biome check packages/render/src/parhelic-circle/ packages/render/src/tangent-halo/ packages/render/src/fog-bow/`: **14 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/{parhelic-circle,tangent-halo,fog-bow}/pass.test.ts src/frame/passes.test.ts`): **4/4 files, 24/24 PASS (`1.49 s`; `parhelic-circle 0.00529 ms`, `tangent-halo 0.02038 ms`, `fog-bow 0.00103 ms`)**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/{parhelic-circle,tangent-halo,fog-bow}/pass.browser.test.ts`): **3/3 files, 6/6 PASS (`2.14 s`, `0` GPU validation errors, `lastUploadedBytes === 0` steady state on all 3 passes):**
  - `[fog-bow 1080p high] warm frame CPU = 0.045 ms (f16=true, sw=false)`
  - `[parhelic-circle] 1080p high warm encode: normalised = 0.030 ms (f16=true, sw=false)`
  - `[tangent-halo] 1080p high frame encode+submit: raw = 0.0184 ms/frame, normalised = 0.0184 ms/frame (f16=true, sw=false)`
