# 2026-12-10 — M3 Tidewater Glacier Calving Mist & Brash-Ice Plumes Polish (`?flags=glacier-calving`, order 373)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)  
**Branch:** `antigravity/feat-render-glacier-calving-polish`  
**Scope:** Strictly `packages/render/src/glacier-calving/**` + this log file.

## What was changed

1. **`packages/render/src/glacier-calving/placement.ts`:**
   - Added `'bioluminescent-fjords-v1'` to `GLACIAL_RICH_GENERATORS` (26/26 live generator parity) with trimmed case-insensitive generator normalization in `glacierCalvingBiomeMode`.
   - Exported `glacierCalvingOneillBandPairCount(ring)` normalizing even (`6 -> 3`), odd (`3 -> 3`), Option A (`bands <= 1` / open rings -> `0`), and **defaulted Option B** (`ends: 'caps'` with omitted/non-finite `bands` and `generator: 'oneill-banded-v1'` -> `3`).
   - Updated `isGlacierCalvingInOneillWindow(ring, absSM)` to use `glacierCalvingOneillBandPairCount(ring)` (fixing missed window-strip exclusion on defaulted `oneill-banded-v1` rings and scaling `WINDOW_STRIP_MARGIN` by `1 / pairs`), and exported multi-tile `isGlacierCalvingPosInOneillWindow(ring, pos)` (`absS(pos)`).
   - Hardened `GlacierCalvingCellCache.sync` cache key with `seed`, `circumferenceM`, `ends`, `glacierCalvingOneillBandPairCount(ring)`, and `generator` so Option A -> defaulted Option B transitions cleanly invalidate cached anchors.
   - Added finite guards on `ring.circumferenceM`, `camS`, and `camU` in `packGlacierCalvingInto`, and extended `GlacierCalvingPassStats` with `lastUsedF16` and `lastUploadedBytes`.
2. **`packages/render/src/glacier-calving/glacier-calving.wgsl`:**
   - Replaced both `discard;` calls with premultiplied `return vec4<f32>(0.0);` (`depthWriteEnabled: false`, `one / one-minus-src-alpha`), preserving Metal TBDR Early-Z.
   - Added `const GC_HDR_CAP: f32 = 0.36;` and `f32` `NaN`-safe hue-preserving `clampGlacierCalvingHdr(rgb, capIn)` (replacing component-wise `min`).
   - Added explicit pre-cast range clamps on all vertex varyings (`u`, `v`, `intensity * distFade`, `phase01`, `surgeRateHz`, `mieGain`, `gc.params.y`) and fragment inputs (`gc.params.z`, `glacierBlueColor.xyz`, `sunFrostColor.xyz` `[0, 64]`, `brashSparkle`) before `gcf16`/`gcvec3`/`gcvec4` casts (zero `pow()`, zero derivatives, ordered `smoothstep`).
3. **`packages/render/src/glacier-calving/pass.ts`:**
   - Fixed read-only depth coalescing bug: evaluated `useShared = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth))` before requiring standalone `colorView`/`depthView`/`encoder.beginRenderPass` (allowing read-only depth coalescing even without standalone views).
   - Exported `GLACIER_CALVING_HDR_CAP`, prebuilt `GLACIER_CALVING_SHADER_F16_WGSL`, `deviceHasShaderF16`, and `usingF16` getter; wired `.catch(() => device.createRenderPipeline(desc))` sync fallback on `createRenderPipelineAsync`.
   - Added zero-allocation upload deduplication for both uniform (`#uploadedUniforms`) and instance (`#uploadedInstances` + `#uploadedInstanceCount`) buffers plus `lastUploadedBytes` telemetry (`0` bytes uploaded on steady-state `reducedMotion`, `floorMod(ctx.timeS, 3600)` live), guarded non-finite `absS(ctx.view)`, skipped redundant `lightAtInto` when all 3 debug overrides are active, and reset `usingF16`/`lastUsedF16`/`lastUploadedBytes` in `destroy()` & `#recordSkip()`.
4. **Tests (`pass.test.ts` & `pass.browser.test.ts`):**
   - Pinned comment-stripped WGSL invariants (`f32` & prebuilt `shader-f16`, zero `discard;`, `GC_HDR_CAP`, `clampGlacierCalvingHdr`, ordered `smoothstep`), `bioluminescent-fjords-v1` glacial-rich classification, defaulted Option B + multi-tile + Option A -> Option B cache invalidation, `0`-byte steady-state `reducedMotion` upload skip, read-only depth coalescing without standalone views, async pipeline `.catch` fallback, and `usingF16`/`lastUsedF16` lifecycle.
   - Verified defaulted Option B `0`-draw/`0`-RGB window exclusion, `lastUploadedBytes === 0` on steady-state `reducedMotion`, and `lastUsedF16 === usingF16` on real Apple Metal 3 WebGPU.

## Verification & Measurements

- **Biome:** `./node_modules/.bin/biome check packages/render/src/glacier-calving/` — `4 files, 0 issues`.
- **TypeScript:** `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit` — `0 errors`.
- **Repo checks:** `node tools/check/src/cli.ts` — all 17 checks passed.
- **Node Vitest (`src/glacier-calving/pass.test.ts`):** `4/4` passed (`9 ms`).
- **Real Apple Metal 3 Chromium WebGPU (`src/glacier-calving/pass.browser.test.ts`):** `2/2` passed (`f16=true, sw=false, drawn=15, calls=1`):
  - `gpu.glacier-calving 1080p high`: **`p50 = 0.1785 ms`**, **`p95 = 0.1785 ms`** (`n=6`, `0` WebGPU validation errors, `lastUploadedBytes === 0` on steady-state `reducedMotion`, defaulted Option B `0`-draw/`0`-RGB exclusion).
