# 2026-12-10 — Salt Mirage Pass Polish (`packages/render/src/salt-mirage/**`)

- **Tool / Model:** `antigravity gemini-4-neon` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-salt-mirage-polish`
- **Scope:** `packages/render/src/salt-mirage/{salt-mirage.wgsl,placement.ts,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log (`docs/log/2026-12-10-feat-render-salt-mirage-polish.md`)

## What Changed

1. **Early-Z Preservation, Per-Instance Vertex Cull & Metal-3-Fast-Math-Safe Hue-Preserving HDR (`packages/render/src/salt-mirage/salt-mirage.wgsl`):**
   - Replaced both Early-Z-breaking fragment `discard;` statements (`env <= 0.01`, `mirrorSheen <= 0.015`) with premultiplied `return vec4<f32>(0.0);` under `depthWriteEnabled: false`, preserving hardware TBDR Early-Z depth rejection.
   - Added per-instance-only ordered-range vertex cull (`!(intensity > 0.01) || !(intensity <= 1e20)`) returning clip-rejected `vec4<f32>(2.0, 2.0, 0.0, 1.0)` with zero-initialized `VOut` (keeping per-vertex `nearRecede`/`farFade` un-culled so large mirage quads never shear across reversed-Z depth occluders) and clamped `f16` varyings (`uvFadePhase`, `glintInfo`).
   - Added `SM_HDR_CAP = 0.30` and Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampSaltMirageHdr(rgb, cap)` (`(rgb >= 0.0) & (rgb <= 1e20)`, mapping `NaN`/negative -> `0`, `> 1e20`/`+Inf` -> `safeCap`, uniformly scaling peaks by `safeCap / max(peak, 1e-5)`, zero `x == x`), plus ordered-range sanitization of `sm.{azureSkyColor,silverSkyColor}.xyz` before `smvec3` (`f16`) cast.

2. **Overflow-Safe Wrap & Canonical O'Neill Option B Parity (`packages/render/src/salt-mirage/placement.ts`):**
   - Exported `saltMirageOneillBandPairCount(ring)` (matching `windowBandPairCount` for explicit even/odd `bands >= 2` capped `<= 12` and normalizing omitted/non-finite `bands` on capped trimmed lowercase `'oneill-banded-v1'` -> `3` pairs, Option A / open -> `0`), overflow-safe `wrapSaltMirageAbsS(pos, circM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`), and `isSaltMiragePosInOneillWindow(ring, pos, halfSpanM)`.
   - Normalized trimmed lowercase `ring.generator` in `saltMirageBiomeMode`, guarded non-finite `camS`/`camU`/`circ`/`widthM` in `packSaltMirageInto`, wrapped `camS` in `sampleGroundH`/`packSaltMirageInto`, and added `lastUploadedBytes` to `SaltMiragePassStats`.

3. **Pre-`writeBuffer` `hasReadOnlyDepth` Coalescing, `shader-f16 -> f32` Fallback & `0`-Byte Upload Dedup (`packages/render/src/salt-mirage/pass.ts`):**
   - Exported prebuilt `SALT_MIRAGE_SHADER_F16_WGSL` and hardened `init()` with `.catch` sync fallback + `shader-f16 -> f32` compile fallback (keeping `createBuffer` after stale-init cancellation check).
   - Moved `useShared = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth))` and standalone target/encoder (`!ctx.colorView || !ctx.depthView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function'`) checks to the top of `encode()` before packing or `writeBuffer`.
   - Switched `camS` to overflow-safe `wrapSaltMirageAbsS`, froze `lightAtInto` at `0` under `reducedMotion`, wrapped live `animTimeS` via `floorMod(ctx.timeS, 3600)`, and added zero-alloc bit-exact `Uint32Array` `#uploadedUniforms` + `#uploadedInstances` dedup (`stats.lastUploadedBytes === 0` steady state / `reducedMotion`, reset in `init()`, `destroy()`, and `#recordSkip()`).

4. **Tests (`packages/render/src/salt-mirage/{pass.test.ts,pass.browser.test.ts}`):**
   - Added Node regression tests for zero `discard` / zero `x == x` WGSL guards, `saltMirageOneillBandPairCount` parity, overflow-safe `wrapSaltMirageAbsS` / `isSaltMiragePosInOneillWindow` at `ts0 = 1e305`, `shader-f16 -> f32` fallback, viewless `hasReadOnlyDepth` coalescing, and `0`-byte steady-state `reducedMotion` upload dedup.
   - Added real Apple Metal 3 WebGPU assertion for `stats.lastUploadedBytes === 0` under `reducedMotion`.

## Verification

- `./node_modules/.bin/biome check packages/render/src/salt-mirage/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/salt-mirage/pass.test.ts src/frame/passes.test.ts`): **2/2 files, 7/7 PASS**
- Real Apple Metal 3 Chromium WebGPU (`src/salt-mirage/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`155 ms`, `gpu.salt-mirage 1080p high (f16=true, sw=false, drawn=64, calls=1): p50 = 0.2133 ms, p95 = 0.2192 ms (n=6)`, `0` GPU validation errors, `0`-px occluder bleed, `lastUploadedBytes === 0` steady state)**
