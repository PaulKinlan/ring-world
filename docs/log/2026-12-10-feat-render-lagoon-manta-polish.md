# 2026-12-10 — Lagoon Manta Pass Polish (`?flags=lagoon-manta`)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
**Branch:** `antigravity/feat-render-lagoon-manta-polish`
**Owned scope:** `packages/render/src/lagoon-manta/**` + this log file.

## What was fixed
1. **Early-Z premultiplied alpha cutoff & `f16`-safe hue-preserving HDR cap (`packages/render/src/lagoon-manta/lagoon-manta.wgsl`):**
   - Replaced all 3 `discard;` calls (`alphaScale <= 0.005`, `r2 > 0.95`, `mask <= 0.01`) with `return vec4<f32>(0.0);` under `depthWriteEnabled: false` premultiplied blending (`one / one-minus-src-alpha`), preserving Metal TBDR Early-Z.
   - Wrapped `flapPhase` into `[0, 2π)` in `vsMain` before casting to `lmf16`, preventing `f16` overflow/precision collapse after long uptimes.
   - Added `const LM_HDR_CAP: f32 = 0.45;` and Metal-3-fast-math-safe ordered-comparison `f32` `clampLagoonMantaHdr(rgbIn, capIn)` at fragment exit, pre-clamped `params.starRgb.xyz` to `[0, 64]`, and clamped `alphaScale`/`depthVis`/`kind` to `[0, 1]` before `lmf16` casts.
2. **Defaulted O'Neill Option B exclusion & non-finite guards (`packages/render/src/lagoon-manta/placement.ts`):**
   - Exported `LAGOON_MANTA_HDR_CAP = 0.45`, `lagoonMantaOneillBandPairCount(ring)` (even `6 -> 3`, odd `3 -> 3`, defaulted omitted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase `oneill-banded-v1` -> `3`, Option A `bands <= 1` / open rings -> `0`), and multi-tile `isLagoonMantaPosInOneillWindow(ring, pos)`.
   - Keyed `scratch.cacheBands` on `lagoonMantaOneillBandPairCount(ring)` so Option A -> defaulted Option B transitions invalidate the cell cache immediately.
   - Normalized `ring.generator` to trimmed lowercase (`glacial-icecap-v1`, `coral-atoll-v1`, `braided-delta-v1`, `archipelago-v1`, `bioluminescent-fjords-v1`), added finite guards for `atmosphere?.density`, `oceanFraction`, `widthM`, `camAbsS`, `camU`, and `camH`, and added `lastUsedF16` & `lastUploadedBytes` to `LagoonMantaPassStats`.
3. **Read-only depth coalescing, `init()` lifecycle & `0`-byte `reducedMotion` deduplication (`packages/render/src/lagoon-manta/pass.ts`):**
   - Evaluated `canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth))` before requiring standalone `colorView`/`depthView`/`encoder.beginRenderPass`.
   - Exported `LAGOON_MANTA_HDR_CAP`, `LAGOON_MANTA_PASS_ORDER`, prebuilt `LAGOON_MANTA_SHADER_F16_WGSL`, `deviceHasShaderF16`, `LagoonMantaPassOptions`, and options-capable `createLagoonMantaPass(opts?)`.
   - Hardened `init()` (`this.destroy()`, `.catch` sync pipeline fallback, second async token guard, `try/catch` buffer cleanup, `usingF16`/`lastUsedF16` lifecycle).
   - Wrapped live `simT` via `floorMod(safeTimeS, 8192)`, passed `LAGOON_MANTA_HDR_CAP` in `params.anim.w`, and added zero-alloc `#uploadedParams` / `#uploadedInstances` deduplication (`lastUploadedBytes === 0` on steady-state `reducedMotion`).

## Verification & Measurements
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/render/src/lagoon-manta/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/lagoon-manta/pass.test.ts`): **4/4 PASS** (`CPU warm pack: 0.0227 ms raw, 0.0227 ms norm, factor=1.00`, budget `< 0.15 ms`)
- Real Apple Metal 3 Chromium WebGPU (`src/lagoon-manta/pass.browser.test.ts`): **3/3 PASS (`151 ms`, `f16=true, sw=false, drawn=128, calls=1: p50=0.1080 ms, p95=0.1110 ms (n=16)`, `0` GPU validation errors, `lastUploadedBytes === 0` on steady-state `reducedMotion`, defaulted Option B `0`-draw exclusion)**
