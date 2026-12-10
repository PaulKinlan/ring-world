# 2026-12-10 — Sea Phosphor Pass Polish (`?flags=sea-phosphor`)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
**Branch:** `antigravity/feat-render-sea-phosphor-polish`
**Owned scope:** `packages/render/src/sea-phosphor/**` + this log file.

## What was fixed
1. **Early-Z additive zero output & hue-preserving `f32` HDR clamp (`packages/render/src/sea-phosphor/sea-phosphor.wgsl`):**
   - Replaced both `discard;` calls (`r2 >= 1.0 || baseGain <= 0.002` and `intensity <= 0.002`) with `return vec4<f32>(0.0);` under additive color blend (`srcFactor: 'one', dstFactor: 'one'`) + no-op alpha blend (`srcFactor: 'zero', dstFactor: 'one'`) with `depthWriteEnabled: false`, preserving Metal TBDR Early-Z while keeping exact zero delta.
   - Replaced channel-independent `min(rawColor, vec3<f32>(hdrCap, hdrCap, hdrCap))` (which shifted cool cyan-blue/aquamarine-teal bioluminescence toward white and allowed `NaN` propagation) with `const SP_HDR_CAP: f32 = 0.42;` and Metal-3-fast-math-safe ordered-comparison `f32` hue-preserving `clampSeaPhosphorHdr(rgbIn, capIn)`.
   - Added `vsMain` culling for `gain <= 0.002` and bounded clamps on all `spf16` varyings (`phase`, `kind`, `hueTint`, `gain`, `lengthM * 0.03125`, `widthM * 0.0625`).
2. **Defaulted O'Neill Option B exclusion & non-finite guards (`packages/render/src/sea-phosphor/placement.ts`):**
   - Exported `SEA_PHOSPHOR_HDR_CAP = 0.42`, `seaPhosphorOneillBandPairCount(ring)` (even `6 -> 3`, odd `3 -> 3`, defaulted omitted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase `oneill-banded-v1` -> `3`, Option A `bands <= 1` / open rings -> `0`), and zero-alloc multi-tile `isSeaPhosphorPosInOneillWindow(ring, pos)`.
   - Keyed `scratch.cacheBands` on `seaPhosphorOneillBandPairCount(ring)` so Option A -> defaulted Option B transitions immediately invalidate the cell cache.
   - Added finite guards on `atmosphere?.density`, `oceanFraction`, `widthM`, `camAbsS`, `camU`, `camH`, and `maxInstances`, and added `lastUsedF16` & `lastUploadedBytes` to `SeaPhosphorPassStats`.
3. **Pre-`writeBuffer` target guards, read-only depth coalescing, `init()` lifecycle & `0`-byte `reducedMotion` deduplication (`packages/render/src/sea-phosphor/pass.ts`):**
   - Guarded `!ctx?.view || !ctx.frameUniforms` and evaluated `canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth))` + standalone view/encoder checks BEFORE packing or calling `writeBuffer`.
   - Exported `SEA_PHOSPHOR_HDR_CAP`, `SEA_PHOSPHOR_PASS_ORDER`, prebuilt `SEA_PHOSPHOR_SHADER_F16_WGSL`, `deviceHasShaderF16`, `SeaPhosphorPassOptions`, and options-capable `createSeaPhosphorPass(opts?)`.
   - Hardened `init()` (`this.destroy()`, `.catch` sync pipeline fallback, dual async token guards, `try/catch` buffer cleanup, `usingF16`/`lastUsedF16` lifecycle).
   - Wrapped live `simT` via `floorMod(safeTimeS, 8192)`, added zero-alloc `#uploadedParams` / `#uploadedInstances` deduplication (`lastUploadedBytes === 0` on steady-state `reducedMotion`), and cleared `#colorAttachment.view` / `#depthAttachment.view` in `destroy()`.

## Verification & Measurements
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/render/src/sea-phosphor/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/sea-phosphor/pass.test.ts src/frame/passes.test.ts`): **2/2 files, 6/6 PASS (`894 ms`; `CPU warm pack: 0.0138 ms`, budget `< 0.15 ms`)**
- Real Apple Metal 3 Chromium WebGPU (`src/sea-phosphor/pass.browser.test.ts`): **3/3 PASS (`147 ms`, `f16=true, sw=false, drawn=159, calls=1: p50=0.1749 ms, p95=0.1818 ms (n=16)`, `0` GPU validation errors, `lastUploadedBytes === 0` on steady-state `reducedMotion`, defaulted Option B `0`-draw exclusion)**
