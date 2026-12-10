# 2026-12-10 — O'Neill Cylinder City Glow Render Pass Polish (`?flags=cylinder-cityglow`, order `355`)

- **Agent / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`, PR `#134`)
- **Branch:** `antigravity/feat-render-cylinder-cityglow-polish`
- **Owned Scope:** `packages/render/src/cylinder-cityglow/**` + this new log file.

## What Changed

1. **`packages/render/src/cylinder-cityglow/model.ts`:**
   - Fixed real defaulted O'Neill Option B misclassification: exported `cylinderCityglowBandPairCount(ring)` (normalizing explicit `bands >= 2` via `windowBandPairCount(ring)` and defaulting omitted or non-finite `bands` on `ends === 'caps'` + trimmed case-insensitive `'oneill-banded-v1'` -> `3` pairs `3L+3W`, `0` on Option A `bands < 2` or open rings) and wired it into `packCylinderCityglowInto` so defaulted Option B cylinders classify as `'option-b'` (`bandPairs = 3`) instead of leaking amber city lights across open glass skylight bays as `'option-a'`.
   - Added overflow-safe `wrapCityglowAbsS(view, circM)` (`TILE_BASE_M`) for extreme `view.ts0`.
   - Froze `lightTimeS = reducedMotion ? 0 : timeS` before both `lightAtInto` and `writeSkyCameraUniforms` so steady-state reduced-motion uniforms stay bit-for-bit identical across advancing `timeS`.
2. **`packages/render/src/cylinder-cityglow/cylinder-cityglow.wgsl`:**
   - Eliminated `f16` exponent `> 65504` overflow in `exp2(...)` across axial spine & end-cap docking hub beacons by clamping `min(d2LogF * 4800.0, 40.0)`, `min(d2LogF * 360.0, 40.0)`, `min(dAxis * dAxis * (1600.0 * CG_LOG2E), 40.0)`, `min(rho2 * (2400.0 * CG_LOG2E), 40.0)`, and `min(ringD * ringD * (2200.0 * CG_LOG2E), 40.0)` in `f32` before casting to `cg_f`.
   - Replaced channel-independent `min(vec3<f32>(accum) * strength, vec3<f32>(maxHdr))` with Metal-3-fast-math-safe IEEE-754 `NaN`/`+Inf`-safe hue-preserving `f32` `clampCityglowHdr(rgb, maxHdr)` at the single `fs()` exit + pre-`cg_vec3` `[0.0, 64.0]` sanitization on `cg.cityCol.rgb` & `cg.beaconCol.rgb`.
3. **`packages/render/src/cylinder-cityglow/pass.ts`:**
   - Resolved `sharedColorPass` & `sharedPipe` BEFORE requiring standalone `ctx.colorView`/`ctx.encoder`/`beginRenderPass`, checked `#layout` before `writeBuffer`, passed `targetW`/`targetH` cleanly to unified 5-arg `applySharedColorViewport`, added zero-alloc `#lastUploadedUniforms` deduplication (`lastUploadedBytes === 0` on steady-state `reducedMotion`), and exposed `lastUsedF16` (both reset cleanly in `destroy()`).
4. **`packages/render/src/cylinder-cityglow/{pass.test.ts,pass.browser.test.ts}`:**
   - Added Node test pinning defaulted Option B `3L+3W` classification, `clampCityglowHdr` & `f32` `exp2` clamps, `sharedColorPass` coalescing without standalone views, `128 B -> 0 B` steady-state `reducedMotion` upload deduplication, and `destroy()` resets.
   - Added Apple Metal 3 Chromium WebGPU test verifying prebuilt `f32`/`f16` `getCompilationInfo()` zero errors, defaulted Option B `'option-b'` rendering (`lit > 20`, `lastUsedF16`), and `0`-byte steady-state `reducedMotion` upload deduplication.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/cylinder-cityglow/`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/cylinder-cityglow/pass.test.ts src/frame/passes.test.ts`): **2/2 files, 10/10 PASS (`1.24 s`; `packCylinderCityglowInto normalised=1802.9 ns/frame (0.00180 ms)` vs `0.05 ms` budget)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/cylinder-cityglow/pass.browser.test.ts`): **1/1 file, 3/3 PASS (`237 ms`, `0` GPU validation errors; `1080p high frame: ms=0.0350 ms, normalised=0.0350 ms, f16=true, software=false` vs `0.5 ms` budget; defaulted Option B `'option-b'` lit `> 20` px, `lastUploadedBytes === 0` on steady-state `reducedMotion`)**
