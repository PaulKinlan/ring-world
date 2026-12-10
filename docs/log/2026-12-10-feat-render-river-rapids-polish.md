# 2026-12-10 — Milestone #125: M3 Sunlit River Rapids & Braided-Delta Whitewater Polish (`?flags=river-rapids`, order 369)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)  
**Branch:** `antigravity/feat-render-river-rapids-polish`  
**Scope:** Strictly `packages/render/src/river-rapids/**` + this log file.

## What was changed

1. **`packages/render/src/river-rapids/placement.ts`:**
   - Exported `riverRapidsOneillBandPairCount(ring)` normalizing even (`6 -> 3`), odd (`3 -> 3`), Option A (`bands <= 1` / open rings -> `0`), and **defaulted Option B** (`ends: 'caps'` with omitted/non-finite `bands` and `generator: 'oneill-banded-v1'` -> `3`).
   - Updated `isRiverRapidsInOneillWindow(ring, absSM)` to use `riverRapidsOneillBandPairCount(ring)` (fixing missed window-strip exclusion on defaulted `oneill-banded-v1` rings and scaling `WINDOW_STRIP_MARGIN` by `1 / pairs`), and exported multi-tile `isRiverRapidsPosInOneillWindow(ring, pos)` (`absS(pos)`).
   - Hardened `RiverRapidsCellCache.sync` cache key with `ring.seed`, `ring.circumferenceM`, `ring.ends`, and `riverRapidsOneillBandPairCount(ring)` so Option A -> defaulted Option B transitions cleanly invalidate cached channel anchors.
   - Added finite guards on `ring.circumferenceM`, `camS`, and `camU` in `packRiverRapidsInto`, and extended `RiverRapidsPassStats` with `lastUsedF16` and `lastUploadedBytes`.
2. **`packages/render/src/river-rapids/river-rapids.wgsl`:**
   - Replaced both `discard;` calls with premultiplied `return vec4<f32>(0.0);` (`depthWriteEnabled: false`, `one / one-minus-src-alpha`), preserving Metal TBDR Early-Z with identical zero color/alpha contribution.
   - Added `const RR_HDR_CAP: f32 = 0.34;` and `f32` `NaN`-safe hue-preserving `clampRiverRapidHdr(rgb, capIn)` (replacing component-wise `min` clamping that could propagate `NaN` or shift hues).
   - Added explicit pre-cast range clamps on all vertex varyings (`across`, `along`, `intensity * distFade`, `phase01`, `speedMps`, `sparkleGain`, `halfLen * 0.1`) and fragment inputs (`rr.params.z`, `rr.shadeColor.xyz`, `rr.sunColor.xyz` `[0, 64]`, `sparkle * 0.32`) before `rrf16`/`rrvec3`/`rrvec4` casts.
   - Preserved zero `pow()`, zero derivatives (`dpdx`/`dpdy`/`fwidth`), ordered numeric `smoothstep(lo < hi)`, and exact `0`-px `reducedMotion` freeze.
3. **`packages/render/src/river-rapids/pass.ts`:**
   - Exported `RIVER_RAPIDS_HDR_CAP`, prebuilt `RIVER_RAPIDS_SHADER_F16_WGSL`, `deviceHasShaderF16`, and `usingF16` getter; wired `.catch(() => device.createRenderPipeline(desc))` sync fallback on `createRenderPipelineAsync`.
   - Added zero-allocation upload deduplication for both uniform (`#uploadedUniforms`) and instance (`#uploadedInstances` + `#uploadedInstanceCount`) buffers plus `lastUploadedBytes` telemetry, achieving exact `0`-byte GPU uploads on steady-state `reducedMotion` frames.
   - Used `floorMod(ctx.timeS, 3600)` for live animation wrapping (clean on negative timestamps), guarded non-finite `absS(ctx.view)`, skipped redundant `lightAtInto` when all three debug overrides are set, and reset `usingF16`/`lastUsedF16`/`lastUploadedBytes` in `destroy()` and `#recordSkip()`.
4. **Tests (`pass.test.ts` & `pass.browser.test.ts`):**
   - Pinned comment-stripped WGSL invariants (`f32` & prebuilt `shader-f16`, zero `discard;`, `RR_HDR_CAP`, `clampRiverRapidHdr`, ordered `smoothstep`), defaulted Option B + multi-tile + Option A -> Option B cache invalidation, `0`-byte steady-state `reducedMotion` upload deduplication, async pipeline `.catch` fallback, and `usingF16`/`lastUsedF16` lifecycle.
   - Verified defaulted Option B `0`-draw/`0`-RGB window exclusion, `lastUploadedBytes === 0` on steady-state `reducedMotion`, and `lastUsedF16 === usingF16` on real Apple Metal 3 WebGPU.

## Verification & Measurements

- **Biome:** `./node_modules/.bin/biome check packages/render/src/river-rapids/` — `4 files, 0 issues`.
- **TypeScript:** `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit` — `0 errors`.
- **Repo checks:** `node tools/check/src/cli.ts` — all 17 checks passed.
- **Node Vitest (`src/river-rapids/pass.test.ts`):** `4/4` passed (`9 ms`).
- **Real Apple Metal 3 Chromium WebGPU (`src/river-rapids/pass.browser.test.ts`):** `2/2` passed (`f16=true, sw=false, drawn=12, calls=1`):
  - `gpu.river-rapids 1080p high`: **`p50 = 0.1110 ms`**, **`p95 = 0.1110 ms`** (`n=6`, `0` WebGPU validation errors, `lastUploadedBytes === 0` on steady-state `reducedMotion`, defaulted Option B `0`-draw/`0`-RGB exclusion).
