# 2026-12-10 — End-Cap Atmospheric Veil Render Pass Polish (`?flags=endcap-veil`)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/feat-render-endcap-veil-polish`
**Scope:** `packages/render/src/endcap-veil/{model.ts,endcap-veil.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}`

## What Changed

1. **Defaulted O'Neill Option B normalization, overflow-safe arc wrapping & non-finite input guards (`model.ts`):**
   - Exported `endcapVeilBandPairCount(ring)` normalizing omitted or non-finite `bands` on trimmed lowercase `'oneill-banded-v1'` (`ends === 'caps'`) to `3` pairs (`'option-b'`, `hubHaloGain = 1.0`) instead of misclassifying as `'option-a'`, while honoring explicit Option A (`bands < 2 -> 0`) and open rings (`0`).
   - Replaced raw `absS(view)` modulo with overflow-safe `wrapEndcapAbsS(view, circM)` (exact modular arithmetic even for huge `ts0 = 1e12`).
   - Guarded `mixSeedPhase(seed)` against non-bigint seeds and sanitized `timeS` with `finiteOr(timeS, 0)` before calling `lightAtInto` and computing `animPhase`.

2. **Metal 3 `shader-f16` `exp2` overflow prevention & hue-preserving HDR cap (`endcap-veil.wgsl`):**
   - Computed `opticalDepth` and `hubPathExpF` in `f32` (`clamp(..., 0.0, 5.5)` and `min(..., 40.0)`) before casting to `ev_f`, preventing `f16` `> 65504` overflow for extreme `hit.tRadius`.
   - Evaluated `hubAureole`, `hubCore`, `hubRing1`, and `hubRing2` `exp2` exponents in `f32` clamped to `40.0` before casting to `ev_f`, preventing `f16` precision loss and overflow on narrow concentric rings.
   - Added Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampEndcapVeilHdr(rgb, maxHdr)` replacing channel-independent `min(max(...))`, and sanitized `ev.sunDir.w`, `ev.cyl1.y`, `ev.cyl1.w`, and `ev.screen.z` in `f32` before `ev_f` casts.

3. **Coalescing gate order, `0`-byte `reducedMotion` upload deduplication, `f16 -> f32` compile fallback & `lastUsedF16` (`pass.ts`):**
   - Resolved `sharedColorPass` & `sharedPipe` before requiring standalone `ctx.colorView`/`ctx.encoder`/`beginRenderPass`, and checked `#layout` up front so no uniforms are uploaded or `'active'` reported when unbindable.
   - Added zero-allocation `#lastUploadedUniforms` deduplication (`lastUploadedBytes === 0` on steady-state `reducedMotion` frames) and `lastUsedF16` telemetry (both reset cleanly in `init()` and `destroy()`).
   - Added automatic `shader-f16 -> f32` pipeline compile fallback in `init()` with post-allocation token cancellation guard.

4. **Regression tests (`pass.test.ts`, `pass.browser.test.ts`):**
   - Added Node unit tests covering defaulted Option B classification, overflow-safe `ts0 = 1e12` wrapping, coalesced encoding without standalone `colorView`/`encoder`, `0`-byte steady-state `reducedMotion` upload skip, `f16 -> f32` compile fallback, and `clampEndcapVeilHdr` / `40.0` WGSL static invariants.
   - Added real WebGPU Chromium assertions verifying defaulted Option B renders byte-identically to explicit `bands: 6`, `lastUploadedBytes === 0` under steady-state `reducedMotion`, and `lastUsedF16 === usingF16`.

## Verification

- `./node_modules/.bin/biome check packages/render/src/endcap-veil/`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/endcap-veil/pass.test.ts src/frame/passes.test.ts`): **2/2 files, 10/10 PASS** (`packEndcapVeilInto normalised = 13709.0 ns/frame (0.01371 ms)` vs `0.05 ms` budget)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/endcap-veil/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`285 ms`, `0` GPU validation errors; `1080p high CPU encode: normalised=0.0200 ms, f16=true, software=false`; defaulted Option B matches explicit `bands: 6` with `0` byte diff; `lastUploadedBytes === 0` on steady-state `reducedMotion`; `lastUsedF16 === usingF16`)**
