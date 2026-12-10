# 2026-12-10 — M3 Dynamic-Soaring Pelagic Albatross Polish (`?flags=ocean-albatross`, order 393)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)  
**Branch:** `antigravity/feat-render-ocean-albatross-polish`  
**Scope:** Strictly `packages/render/src/ocean-albatross/**` + this log file.

## What was changed

1. **`packages/render/src/ocean-albatross/placement.ts`:**
   - Exported canonical `OCEAN_ALBATROSS_HDR_CAP = 0.48` and added `'bioluminescent-fjords-v1'` & `'archipelago-v1'` to `PELAGIC_RICH_GENERATORS` with trimmed case-insensitive generator normalization.
   - Exported `oceanAlbatrossOneillBandPairCount(ring)` normalizing even (`6 -> 3`), odd (`3 -> 3`), Option A (`bands <= 1` / open rings -> `0`), and **defaulted Option B** (`ends: 'caps'` with omitted/non-finite `bands` and `generator: 'oneill-banded-v1'` -> `3`).
   - Updated `isOceanAlbatrossInOneillWindow(ring, absSM)` to use `oceanAlbatrossOneillBandPairCount(ring)` (fixing missed recessed `-8 m` glass window exclusion on defaulted `oneill-banded-v1` rings), exported multi-tile `isOceanAlbatrossPosInOneillWindow(ring, pos)` (`absS(pos)`), and keyed both `cacheBands` and `cacheGroundBands` on `oceanAlbatrossOneillBandPairCount(ring)` so Option A -> defaulted Option B transitions cleanly invalidate cached records.
   - Added finite guards on `atmosphere?.density`, `star?.luminositySun`, `oceanFraction`, `camAbsS`, and `camU`, and extended `OceanAlbatrossPassStats` with `lastUsedF16` and `lastUploadedBytes`.
2. **`packages/render/src/ocean-albatross/ocean-albatross.wgsl`:**
   - Replaced both `discard;` calls with premultiplied `return vec4<f32>(0.0);` (`depthWriteEnabled: false`, `one / one-minus-src-alpha`), preserving Metal TBDR Early-Z.
   - Added `const OA_HDR_CAP: f32 = 0.48;` and `f32` `NaN`-safe hue-preserving `clampOceanAlbatrossHdr(rgb, capIn)` (replacing component-wise `min`).
   - Hardened `quadRight`, `camBillboardUp`, and `quadFwd` normalizations with `max(1e-4, length(...))` guards to eliminate zero-length `normalize()` `NaN`s near collinear camera angles.
   - Added explicit pre-cast range clamps on all vertex varyings (`corner`, `bankAngle`, `variant`, `distFade`, `sunRim`, `dorsalSun`, `underWing`) before `oaf16(...)` casts and clamped `params.starRgb.xyz` (`[0, 64]`), `daylight`, and `goldenFactor` (`[0, 1]`) (zero `pow()`, zero derivatives, ordered `smoothstep`).
3. **`packages/render/src/ocean-albatross/pass.ts`:**
   - Fixed read-only depth coalescing bug: evaluated `canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth))` before requiring standalone `colorView`/`depthView`/`encoder.beginRenderPass` (enabling read-only depth coalescing without standalone views).
   - Exported `OCEAN_ALBATROSS_HDR_CAP`, `OCEAN_ALBATROSS_PASS_ORDER`, prebuilt `OCEAN_ALBATROSS_SHADER_F16_WGSL`, `deviceHasShaderF16`, `OceanAlbatrossPassOptions`, and typed `createOceanAlbatrossPass(opts?)` (preserving default `RenderPassFactory`).
   - Hardened `init()` with `this.destroy()`, `.catch(() => device.createRenderPipeline(pipelineDesc))` sync fallback, second async token guard, `try / catch` cleanup, and `usingF16` / `lastUsedF16` lifecycle (reset cleanly in `destroy()` & top of `encode()`).
   - Added zero-allocation upload deduplication for both `#uploadedParams` (`floorMod(safeTimeS, 8192)` live, frozen `19.6` on `reducedMotion`) and `#uploadedInstances` + `lastUploadedBytes` telemetry (`0` bytes uploaded on steady-state `reducedMotion`).
4. **Tests (`pass.test.ts` & `pass.browser.test.ts`):**
   - Pinned comment-stripped WGSL invariants (`f32` & prebuilt `shader-f16`, zero `discard;`, `OA_HDR_CAP`, `clampOceanAlbatrossHdr`, ordered `smoothstep`), defaulted Option B + multi-tile + Option A -> Option B cache invalidation, `0`-byte steady-state `reducedMotion` upload deduplication, read-only depth coalescing without standalone views, async pipeline `.catch` fallback, and `usingF16`/`lastUsedF16` lifecycle.
   - Verified defaulted Option B `0`-draw window exclusion, `usingF16`/`lastUsedF16` parity, and `lastUploadedBytes === 0` on steady-state `reducedMotion` on real Apple Metal 3 WebGPU.

## Verification & Measurements

- **Biome:** `./node_modules/.bin/biome check packages/render/src/ocean-albatross/` — `4 files, 0 issues`.
- **TypeScript:** `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit` — `0 errors`.
- **Repo checks:** `node tools/check/src/cli.ts` — all 17 checks passed.
- **Node Vitest (`src/ocean-albatross/pass.test.ts`):** `6/6` passed (`cpu.ocean-albatross warm pack: 0.0575 ms raw, 0.0575 ms norm, factor=1.00`, budget `< 0.15 ms` real / `1.5 ms` CI 10x).
- **Real Apple Metal 3 Chromium WebGPU (`src/ocean-albatross/pass.browser.test.ts`):** `3/3` passed (`f16=true, sw=false, drawn=80, calls=1`):
  - `gpu.ocean-albatross 1080p high`: **`p50 = 0.1075 ms`**, **`p95 = 0.1097 ms`** (`n=16`, `0` WebGPU validation errors, `lastUploadedBytes === 0` on steady-state `reducedMotion`, defaulted Option B `0`-draw exclusion).
