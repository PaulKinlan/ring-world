# Session Log — M5 Shelter Hearth Render Pass Polish (`?flags=shelter-hearth`)

- **Date:** 2026-12-10
- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-shelter-hearth-polish`
- **Scope:** `packages/render/src/shelter-hearth/{types.ts,shelter-hearth.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log (`6` files total; zero edits to `packages/core`, `packages/render/src/index.ts`, any other pass, prior logs, or `pnpm-lock.yaml`).

## What Changed

1. **Defaulted O'Neill Option B `oneill-banded-v1` Exclusion Fix & Multi-Tile Helper (`types.ts`):**
   - Exported `shelterHearthOneillBandPairCount(ring)` (normalizing explicit `bands >= 2` and omitted/non-finite `bands` on `ends === 'caps' && generator === 'oneill-banded-v1'` to `3` pairs; `0` on Option A `bands <= 1` or open rings) and multi-tile wrap-safe `isShelterHearthPosInOneillWindow(ring, pos, radiusM?)`.
   - Updated `isShelterHearthInOneillWindow` to evaluate Option B strip phase using `shelterHearthOneillBandPairCount(ring)`, fixing the bypass where defaulted Option B cylinders (`bands: undefined` or `NaN` on `oneill-banded-v1`) allowed shelter campfires & woodsmoke plumes onto glass skylight bays.
   - Added `lastUploadedBytes` telemetry to `ShelterHearthPassStats`.

2. **NaN-Safe `f32` Hue-Preserving HDR Cap, Safe Normalizers & `[0, 64]` Pre-Cast `f16` Clamps (`shelter-hearth.wgsl`):**
   - Added `safeShNorm3(v, fallback)` for billboard basis vectors in `vsMain`.
   - Added explicit `[-64, 64]` / `[0, 64]` pre-cast clamps before all `shf16` / `shvec3` / `shvec4` casts across `vsMain` and `fsMain`.
   - Promoted the final HDR cap from `shvec3` (`f16`) to `NaN`-safe `f32` hue-preserving `clampShelterHearthHdr(rgb, hdrCap)` (`select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0))` + clamped `hdrCap`), eliminating Metal 3 `f16` `+Inf * (cap / +Inf) = NaN` black squares while preserving zero `pow()`, zero screen-space derivatives, and strictly ordered numeric `smoothstep(lo < hi)`.

3. **True `0`-Byte `reducedMotion` Uniform + Instance Upload Deduplication, `lastUsedF16` Mirror & Coalescing Guard (`pass.ts`):**
   - Added `lastUsedF16` mirror alongside `usingF16` (committed after both `#initToken` async guards and reset cleanly in `destroy()`).
   - Added zero-alloc `#lastUploadedUniforms` & `#lastUploadedInstances` deduplication (`lastUploadedBytes === 0` on steady-state `reducedMotion` frames) while preserving `ctx.view.timeS` solar lighting fidelity.
   - Guarded standalone `ctx.encoder.beginRenderPass` before `writeBuffer` while allowing coalesced `sharedColorPass` rendering without requiring standalone `ctx.colorView`/`ctx.depthView`.

4. **Unit & Real Apple Metal 3 WebGPU Coverage (`pass.test.ts`, `pass.browser.test.ts`):**
   - Added Node unit test pinning defaulted Option B `oneill-banded-v1` (omitted & `NaN` `bands`, Option A, open ring, multi-tile `TILE_BASE_M` wrap), `clampShelterHearthHdr`, `safeShNorm3`, `[0, 64]` clamps, comment-stripped zero `pow()`/derivatives, `usingF16`/`lastUsedF16` reset, and `0`-byte `reducedMotion` upload deduplication.
   - Extended Apple Metal 3 WebGPU test with `lastUploadedBytes === 0` under `reducedMotion`, defaulted Option B `oneill-banded-v1` `0`-draw/`0`-px window exclusion + lit land-strip draw, `usingF16 === lastUsedF16`, and `f32`/`shader-f16` `getCompilationInfo()` zero-error checks.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/shelter-hearth/`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/shelter-hearth/ src/frame/passes.test.ts`): **2/2 files, 8/8 PASS (`3.20 s`)**
  - `packShelterHearthsInto(48) raw=0.0029ms norm=0.0029ms (factor=1.00)` (real budget `< 0.05 ms/frame`)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/shelter-hearth/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`93 ms`, `0` WebGPU validation errors)**
  - `gpu.shelter-hearth 1080p high (f16=true, sw=false, drawn=12, calls=1): p50 = 0.3596 ms, p95 = 0.3628 ms (n=6)`
