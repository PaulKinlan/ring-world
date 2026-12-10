# 2026-12-10 — M3 Breaching Coastal Dolphin Pods Polish (`?flags=ocean-dolphins`, order 372)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)  
**Branch:** `antigravity/feat-render-ocean-dolphins-polish`  
**Scope:** Strictly `packages/render/src/ocean-dolphins/**` + this log file.

## What was changed

1. **`packages/render/src/ocean-dolphins/placement.ts`:**
   - Exported canonical `OCEAN_DOLPHINS_HDR_CAP = 0.42` and `oceanDolphinsOneillBandPairCount(ring)` normalizing even (`6 -> 3`), odd (`3 -> 3`), Option A (`bands <= 1` / open rings -> `0`), and **defaulted Option B** (`ends: 'caps'` with omitted/non-finite `bands` and `generator: 'oneill-banded-v1'` -> `3`).
   - Updated `isOceanDolphinsInOneillWindow(ring, absSM)` to use `oceanDolphinsOneillBandPairCount(ring)` (fixing missed window-strip exclusion on defaulted `oneill-banded-v1` rings), exported multi-tile `isOceanDolphinsPosInOneillWindow(ring, pos)` (`absS(pos)`), and keyed `cacheBands` on `oceanDolphinsOneillBandPairCount(ring)` so Option A -> defaulted Option B switches cleanly invalidate cached pod anchors.
   - Added finite guards on `ring.atmosphere?.density`, `ring.oceanFraction`, `camAbsS`, and `camU`, and extended `OceanDolphinsPassStats` with `lastUsedF16` and `lastUploadedBytes`.
2. **`packages/render/src/ocean-dolphins/ocean-dolphins.wgsl`:**
   - Replaced both `discard;` statements with premultiplied `return vec4<f32>(0.0);` (`depthWriteEnabled: false`, `one / one-minus-src-alpha`), preserving Metal TBDR Early-Z with identical zero color/alpha contribution.
   - Added `const OD_HDR_CAP: f32 = 0.42;` and `f32` `NaN`-safe hue-preserving `clampOceanDolphinHdr(rgb, capIn)` (replacing component-wise `f16` `min(...)` clipping that could propagate `NaN` or shift hues).
   - Added pre-cast range clamps on vertex varyings (`corner`, `leapU`, `phase`, `gain`, `splashBurst`, `pitchSlope`) and `params.starRgb.xyz` (`[0, 64]`) before `odf16`/`odvec3`/`odvec4` casts so `shader-f16` stays strictly finite and overflow-free.
   - Kept zero `pow()`, zero derivatives (`dpdx`/`dpdy`/`fwidth`), ordered numeric `smoothstep(lo < hi)`, and exact `11.2` `reducedMotion` freeze.
3. **`packages/render/src/ocean-dolphins/pass.ts`:**
   - Exported `OCEAN_DOLPHINS_HDR_CAP`, `OCEAN_DOLPHINS_PASS_ORDER`, prebuilt `OCEAN_DOLPHINS_SHADER_F16_WGSL`, `deviceHasShaderF16`, `OceanDolphinsPassOptions`, and typed `createOceanDolphinsPass(opts?)` (alongside default `RenderPassFactory`).
   - Hardened `init()` with `this.destroy()`, `.catch(() => device.createRenderPipeline(pipelineDesc))` sync fallback, second async token guard, `try / catch` buffer cleanup, and `usingF16` / `lastUsedF16` lifecycle (reset cleanly in `destroy()` and at the top of `encode()`).
   - Added zero-allocation upload deduplication for both `paramsBuffer` (`floorMod(safeTimeS, 8192)` live, frozen `11.2` on `reducedMotion`) and `instanceBuffer` (`#uploadedInstances` + `#uploadedCount`) plus `lastUploadedBytes` telemetry (`0` bytes uploaded on steady-state `reducedMotion`).
   - Fixed coalescing check to `Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth))` and guarded finite `ctx.width`/`ctx.height`.
4. **Tests (`pass.test.ts` & `pass.browser.test.ts`):**
   - Pinned comment-stripped WGSL invariants on `f32` & prebuilt `shader-f16` (zero `discard;`, `OD_HDR_CAP`, `clampOceanDolphinHdr`, zero `pow`/`dpdx`/`meta:`, ordered `smoothstep`), defaulted Option B + multi-tile + Option A -> Option B cache invalidation, `0`-byte steady-state `reducedMotion` upload deduplication, async pipeline `.catch` fallback, read-only depth coalescing without standalone views, `rp.end()` throw view cleanup, and `usingF16`/`lastUsedF16` lifecycle.
   - Verified defaulted Option B `0`-draw/`0`-px window exclusion, `usingF16`/`lastUsedF16` parity, and `lastUploadedBytes === 0` on steady-state `reducedMotion` on real Apple Metal 3 WebGPU.

## Verification & Measurements

- **Biome:** `./node_modules/.bin/biome check packages/render/src/ocean-dolphins/` — `4 files, 0 issues`.
- **TypeScript:** `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit` — `0 errors`.
- **Repo checks:** `node tools/check/src/cli.ts` — all 17 checks passed.
- **Node Vitest (`src/ocean-dolphins/pass.test.ts`):** `5/5` passed — CPU warm pack `ms=0.0178`, `normalised=0.0112` (`factor=1.59`, budget `< 0.15 ms` real / `1.5 ms` CI 10x).
- **Real Apple Metal 3 Chromium WebGPU (`src/ocean-dolphins/pass.browser.test.ts`):** `3/3` passed (`f16=true, sw=false, drawn=128, calls=1`):
  - `gpu.ocean-dolphins 1080p high`: **`p50 = 0.1078 ms`**, **`p95 = 0.1084 ms`** (`n=16`, `0` WebGPU validation errors, `lastUploadedBytes === 0` on steady-state `reducedMotion`, defaulted Option B `0`-draw/`0`-px exclusion).
