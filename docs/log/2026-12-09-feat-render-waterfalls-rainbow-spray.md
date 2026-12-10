# 2026-12-09 — Physical 42° Waterfall Mist Rainbows, Billowing Spray Plumes & Accelerated Cascade Streaks

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm role `@terrain-fix`)
- **Branch:** `antigravity/feat-render-waterfalls-rainbow-spray`
- **Scope:** Strictly inside `packages/render/src/waterfalls/**` + session log (zero `packages/core`, `index.ts`, lockfile, or other-pass edits; zero extra render passes, textures, or uniform buffer bytes; preserves 100% of `#2439`'s Metal 3 `shader-f16` and override specializations).

## What was built

1. **Physical `42°` Antisolar Mist Rainbow (`packages/render/src/waterfalls/waterfalls.wgsl`, `mist.ts`):**
   - Added algebraic C1 spectral dispersion (`wfRainbowBell` / `evalMistRainbow` in WGSL + exact CPU mirror `evaluateMistRainbowRgb` in `mist.ts`, zero `pow()`/`exp()`).
   - Evaluates `cosAnti = dot(rd, -sunDir)` across the physical primary rainbow band `[0.720, 0.772]` centered on `cos(42°) ≈ 0.743` (`R -> O -> Y -> G -> B -> V`), strictly gated to daylight (`WF_SUN_LIT`, `sunVis > 0.15`, `sunDir.z > 0.02`) so night/eclipse and non-antisolar views pay zero extra shading cost.
   - Shimmers directly inside both hero ray-marched mist volumes (`fsVolume`) and laptop/mid spray billboards (`fsBillboard`).

2. **Billowing Base Mist Plumes & Warm Dawn/Dusk Sun Rim-Lighting (`waterfalls.wgsl`, `pass.ts`):**
   - Added upward/outward billowing impact-zone spray breakup (`plumeCurl`) in both `fsVolume` (lower basin `basePlumeMask`) and `fsBillboard`.
   - Added warm dawn/dusk sun rim-lighting (`evalWarmMistRim`) modulated by `wf.sunInfo.y` (`warmth`) and `sunVis` so plunge-basin spray plumes catch golden-amber rim light at sunrise/sunset.
   - Added `reducedMotion?: boolean` in `WaterfallsPassOptions` + `setReducedMotion(boolean)` / `reducedMotion` on `WaterfallsPass`: freezes `animTimeS = 0` for ribbons, billboards, and volumes while keeping solar `lightTimeS` accurate, and packs `reducedMotion` into the previously unused `wf.camForward.w` slot to freeze `ignNoise` phase to `0` (exact `0`-byte frame freeze across arbitrary time deltas).

3. **Accelerated Vertical Foam Ribbons & Rock-Ledge Breakup (`waterfalls.wgsl`):**
   - Preserved `#2439`'s exact `RIBBON_FRESNEL_F32_SNIPPET` (`shader-f16`) verbatim.
   - Added gravity-accelerated streak elongation (`accelStretch = 1 / (1 + 0.52 * vDown)`) and progressive narrowing/aeration down the drop, plus terraced rock-ledge foam bursts (`ledgeBurst`) and aerated backlit rim boost so cascades read fluid and volumetric at both `50 m` walking and `400 m` flying distances.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS (14/14 repo checks incl. `wgsl`, `exports`, `content-manifest`)**
- `pnpm exec biome check packages/render/src/waterfalls/`: **PASS (0 issues)**
- `@arcward/render tsc --noEmit`: **PASS (0 errors)**
- `@arcward/render` Node Vitest `src/waterfalls/`: **7/7 files, 39/39 tests PASS** (pins spectral ordering `outer R > G > B`, `mid G > R,B`, `inner B > G`, daylight gating, `#2439` `shader-f16` & specialization parity, and `reducedMotion` uniform packing).
- `@arcward/render` Real Apple Metal 3 Chromium WebGPU `src/waterfalls/pass.browser.test.ts`: **1/1 file, 6/6 tests PASS**:
  - `waterfalls-128x72.json` golden diff: **`0.88%`** (`< 2.00%` threshold, zero regression)
  - Hero `42°` antisolar mist rainbow: **`chromaDelta = 58`**, warm encode CPU **`0.070 ms`**
  - `reducedMotion` freeze across `+45 s` delta: **`maxPixelDiff === 0`** (exact 0-byte freeze), live motion `maxPixelDiff > 4`, **`0` WebGPU validation errors**.
