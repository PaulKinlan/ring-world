# 2026-12-10 — Eclipse Corona Render Pass Polish (`?flags=eclipse-corona`)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/feat-render-eclipse-corona-polish`
**Scope:** `packages/render/src/eclipse-corona/{model.ts,eclipse-corona.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}`

## What Changed

1. **Defaulted O'Neill Option B fix, zero-alloc `resultOut` & overflow-safe arc wrapping (`model.ts`):**
   - Exported `eclipseCoronaBandPairCount(ring)` normalizing omitted/non-finite `bands` on trimmed lowercase `'oneill-banded-v1'` (`ends === 'caps'`) to `3` pairs (`'oneill-option-b'`) instead of falsely skipping with `'option-a'` (`0` draws), while preserving explicit Option A (`bands < 2 -> 0`) and open rings (`0`).
   - Added `scratch.result` + optional `resultOut` parameter to `packEclipseCoronaInto` so `EclipseCoronaPass.encode` allocates zero objects per frame while preserving non-aliasing behavior for direct callers.
   - Replaced raw `absS(view)` modulo with overflow-safe `wrapEclipseCoronaAbsS(view, circM)` (using `TILE_BASE_M`), guarded `mixSeedPhase(seed)` against non-bigint seeds, and sanitized `lightTimeS` with `finiteOr(lightTimeS, 0)`.

2. **Metal 3 `shader-f16` `invR` `+Inf`/`NaN` fix & hue-preserving HDR cap (`eclipse-corona.wgsl`):**
   - Replaced `ec_f(select(0.0, 1.0 / r, r > 1e-5))` (which overflowed `f16` `> 65504` to `+Inf` -> `NaN` for `1e-5 < r < 1.527e-5` right at solar center) with `f32` `limbAlignF = clamp(select(0.0, (u * beadCos + v * beadSin) / r, r > 1e-4), -1.0, 1.0)` before casting to `ec_f`.
   - Replaced channel-independent `min(...)` with Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampEclipseCoronaHdr(rgb, maxHdr)` and sanitized `diamondWeight`, `strength`, `maxHdr`, and `habitatMask`.

3. **Pre-`writeBuffer` `#layout` guard, `0`-byte `reducedMotion` upload deduplication, `f16 -> f32` compile fallback & `lastUsedF16` (`pass.ts`):**
   - Moved `#layout` check up front before any `writeBuffer` or `'active'` status update, and passed `this.#scratch.result` for zero-alloc packing.
   - Added zero-allocation `#lastUploadedUniforms` deduplication (`lastUploadedBytes === 0` on steady-state `reducedMotion` frames) and `lastUsedF16` telemetry (both reset cleanly in `init()`/`destroy()`).
   - Added automatic `shader-f16 -> f32` pipeline compile fallback in `init()` with post-allocation token cancellation guard.

4. **Regression tests (`pass.test.ts`, `pass.browser.test.ts`):**
   - Added Node unit tests covering defaulted Option B classification, zero-alloc `resultOut`, extreme `ts0 = 1e12` wrapping, `0`-byte steady-state `reducedMotion` upload deduplication, `f16 -> f32` compile fallback, and `clampEclipseCoronaHdr` / `r > 1e-4` WGSL invariants.
   - Added real Apple Metal 3 Chromium WebGPU assertions verifying defaulted Option B renders byte-identically to explicit `bands: 6`, `lastUploadedBytes === 0` under steady-state `reducedMotion`, and `lastUsedF16 === usingF16`.

## Verification

- `./node_modules/.bin/biome check packages/render/src/eclipse-corona/`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/eclipse-corona/pass.test.ts src/frame/passes.test.ts`): **2/2 files, 10/10 PASS** (`packEclipseCoronaInto normalised = 0.01381 ms/frame` vs `0.05 ms` budget)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/eclipse-corona/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`497 ms`, `0` GPU validation errors; `eclipse-corona 1080p high frame: ms=6.5450 norm=6.5450 f16=true software=false`; defaulted Option B matches explicit `bands: 6` with `0` byte diff; `lastUploadedBytes === 0` on steady-state `reducedMotion`; `lastUsedF16 === usingF16`)**
