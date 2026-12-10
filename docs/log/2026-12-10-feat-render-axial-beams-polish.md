# 2026-12-10 — Axial Beams Render Pass Polish (`?flags=axial-beams`)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/feat-render-axial-beams-polish`
**Scope:** `packages/render/src/axial-beams/{model.ts,axial-beams.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}`

## What Changed

1. **Defaulted O'Neill Option B normalization & overflow-safe arc wrapping (`model.ts`):**
   - Exported `axialBeamsBandPairCount(ring)` normalizing omitted or non-finite `bands` on trimmed lowercase `'oneill-banded-v1'` (`ends === 'caps'`) to `3` pairs (`'option-b'`) instead of misclassifying as `'option-a'` light-tube, while preserving explicit Option A (`bands < 2 -> 0`) and open rings (`0`).
   - Replaced raw `absS(view)` modulo with overflow-safe `wrapAxialBeamsAbsS(view, circM)` (using `TILE_BASE_M`, exact even for huge `ts0 = 1e12`) and derived `camSNorm` from `floorMod(camAbsS / ring.circumferenceM, 1)`.
   - Optional-chained `ring.atmosphere?.tintRGB`.

2. **Metal 3 `shader-f16` phase wrapping, `exp2` clamps & hue-preserving HDR cap (`axial-beams.wgsl`):**
   - Wrapped all remaining `sin(...)` phase arguments (`wispPhase`, `shearPhase`, `shimmerPhase`) with `abWrapPhase(...)` in `f32` before `ab_f` casts, eliminating `f16` precision loss/overflow at large `uNorm`.
   - Clamped all `exp2` exponents (`axialMist`, `crossCurtain`, `tubeCore`, `tubeHalo`) to `<= 40.0` in `f32` before `ab_f` casts.
   - Replaced channel-clipping `min(...)` with Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampAxialBeamsHdr(rgb, maxHdr)` and pre-`ab_vec3`/`ab_f` sanitization on `ab.beamCol.rgb`, `ab.mistCol.rgb`, `ab.anim0.w`, and `strength`.

3. **Coalescing gate order, `0`-byte `reducedMotion` upload deduplication, `f16 -> f32` compile fallback & `lastUsedF16` (`pass.ts`):**
   - Checked `#layout` up front and resolved coalesced `sharedColorPass` paths before requiring standalone `ctx.colorView`/`ctx.encoder`/`beginRenderPass`.
   - Added zero-allocation `#lastUploadedUniforms` deduplication (`lastUploadedBytes === 0` on steady-state `reducedMotion` frames) and `lastUsedF16` telemetry (both reset cleanly in `destroy()`).
   - Added automatic `shader-f16 -> f32` compile fallback in `init()` with post-allocation token cancellation guard.

4. **Regression tests (`pass.test.ts`, `pass.browser.test.ts`):**
   - Added Node unit tests covering defaulted Option B band normalization, extreme `ts0 = 1e12` wrapping, coalescing without standalone views, `0`-byte steady-state `reducedMotion` upload deduplication, `f16 -> f32` compile fallback, and `clampAxialBeamsHdr` / `40.0` WGSL static invariants.
   - Added real Apple Metal 3 Chromium WebGPU assertions verifying defaulted Option B renders byte-identically to explicit `bands: 6`, `lastUploadedBytes === 0` under steady-state `reducedMotion`, `lastUsedF16 === usingF16`, and real `1920x1080` GPU timestamp budgets.

## Verification

- `./node_modules/.bin/biome check packages/render/src/axial-beams/`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/axial-beams/pass.test.ts src/frame/passes.test.ts`): **2/2 files, 9/9 PASS** (`packAxialBeamsInto normalised = 943.5 ns/frame (0.00094 ms)` vs `0.05 ms` budget)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/axial-beams/pass.browser.test.ts`): **1/1 file, 3/3 PASS (`250 ms`, `0` GPU validation errors; `1080p high frame encode: normalisedMs=0.0450 ms, f16=true, sw=false`; `metal3 1920x1080: p50=1.1556 ms, p95=1.1659 ms (n=16)` <= `1.2 ms` real budget; defaulted Option B matches explicit `bands: 6` with `0` byte diff; `lastUploadedBytes === 0` on steady-state `reducedMotion`; `lastUsedF16 === usingF16`)**
