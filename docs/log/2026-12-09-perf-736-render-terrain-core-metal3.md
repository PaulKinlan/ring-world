# 2026-12-09 — Terrain Core Shaders & Pass Metal 3 Optimization (`packages/render/src/terrain/{terrain.wgsl,terrain-material.wgsl,pass.ts}`)

- **Tool / Model:** Antigravity (`gemini-flash-next`), swarm worker `light`
- **Issue Refs:** `#736`, `#2280`
- **Branch:** `antigravity/perf-736-render-terrain-core-metal3`
- **Scope:** Strictly `packages/render/src/terrain/{terrain.wgsl,terrain-material.wgsl,pass.ts,pass-lifecycle.test.ts}` + this log file (zero edits to `wasm/`, `cache.ts`, `select.ts`, `stream.ts`, `mesh.ts`, `materials/`, `index.ts`, `packages/core`, `shadows/`, `queue.browser.test.ts`, `surfaces-wiring.browser.test.ts`, or `pnpm-lock.yaml`).

## Apple Metal 3 Profiling Methodology & Findings

1. **Isolation vs. Thermal Creep on Metal 3:**
   - Serializing passes with one `beginRenderPass` per `CommandEncoder` submit, `await readBuf.mapAsync(GPUMapMode.READ)`, and inter-submit settling (`8–12 ms` cool gap) eliminated thermal clock creep (`SELF` drift `0.03%–0.4%` across entire runs: e.g. `2.7567 -> 2.7560 ms` in `R9`, `2.8120 -> 2.8176 ms` in `R11-1`).
   - Using that baseline, `evaluateTerrainSurfaceGrad` accounted for `61.57%` (`1.70 ms` of `2.75 ms`) on near flat ground (`1440p`) and `80.04%` (`~8.3 ms` of `~10 ms`) on steep cliffs, `shadowAt` for `26.73%` (`shadows/` out of scope), `ambientAt` for `4.83%`, and `sampleMatFootprint` for `2.87%`; in `fsPrepass` (`0.785 ms` near flat `1440p`), `evaluateTerrainSurfacePrepassGrad` accounted for `54.01%` (`0.425 ms`).

2. **Verified Kept Wins (`>= 5%` Speedup on Apple Metal 3 with `>= 99.99% <= 1e-3` Parity & `0` NaNs):**
   - **Vertex-stage specialization (`TER_HAS_WATER`, `TER_HAS_SUPPRESS`, `TER_HAS_WINDOW_CUTOUT`) in `terrain.wgsl` + `pass.ts`:**
     - `pass.ts` previously passed specialization `constants` only on `fragment`, so `vs`, `vsPrepass`, and `vsPrepassFar` always compiled with default `true` overrides and executed per-corner `resolveWaterCorner` water/suppression work (`heightTex` up to 8 corner checks per morphed vertex) plus `suppressWaterStateAt` and window cutout coordinate math on every vertex — even on open rings, zero suppression, or dry tiles where `TILE_LAYER_FLAG_WATER === 0` (`minH > WATER_LEVEL_M + 0.15` for both resident and morph-parent layers).
     - Added `override TER_HAS_WATER: bool = true;` in `terrain.wgsl`, short-circuited `resolveWaterCorner` (`!TER_HAS_WATER || r >= waterLevel`), gated `suppressWaterStateAt` behind `TER_HAS_WATER && TER_HAS_SUPPRESS`, gated `sBandCoord` on `TER_HAS_WINDOW_CUTOUT`, and wired `vertex.constants` across all five specialized pipeline families (`#specSurf`, `#specSurfFar`, `#specM1`, `#specPrepass`, `#specPrepassFar`) cleanly without altering `fragment.constants`.
     - Measured on multi-tile dry workloads on Metal 3 (`pctWithin1e3: 100`, `maxAbsDiff: 0`, `nanCount: 0`):
       - `120` dry tiles `1440p` (`R8`): `aP10 3.2393 -> bP10 2.9859 ms` (**`-7.82%` p10**, **`-8.60%` paired**, `p50 4.1959 -> 3.4106 ms`); `fsPrepass` `120` dry tiles `1440p`: `-9.56%` p10 (`2.2633 -> 2.0470 ms`).
       - `120` dry tiles (`R9`): `-6.99%` paired (`1440p`), `-9.70%` p10 (`1080p`); `pre120_1080` (`R10`): `-7.01%` p50 (`-6.31%` trim).
       - `152` dry tiles (`R11-1`): `-8.80%` p50 (`8.3405 -> 7.6069 ms`, `1440p`) and `-12.86%` p50 (`5.4581 -> 4.7561 ms`, `1080p`); `R12` SwiftShader prepass: `-44.74%` (`152.67 -> 84.37 ms`).
   - **Single-branch snow sampling (`sSnow`) in `terrain-material.wgsl`:**
     - `evaluateTerrainSurfaceGrad` previously executed `var sSnow = surfaceSamplePlanarTap(...)` unconditionally and then immediately overwrote `sSnow = surfaceSampleLayer(...)` on steep snowy triplanar pixels (`TER_HAS_FINE && TER_HAS_TRIPLANAR && triFactor * 0.5 > 0.004 && snowSampleW >= 0.18`).
     - Converted to an `if / else` so planar-only taps are never evaluated and discarded when `surfaceSampleLayer` runs, saving up to 4 mipmapped texture fetches and derivative/decode ALU on steep snowy cliffs (`0%` change when `!TER_HAS_SNOW` or `!TER_HAS_TRIPLANAR`).
     - Measured on snowy steep terrain on Metal 3 (`pctWithin1e3: 100`, `maxAbsDiff: 0`, `nanCount: 0`):
       - `1440p`: **`-12.11%` p10 / `-13.93%` paired** (`4.4104 -> 3.7961 ms p50`, `R9`), `-21.24%` p50 / `-16.98%` trim / `-12.40%` paired (`R10`), `-14.92%` paired (`R11-1`).
       - `1080p`: `-13.03%` p50 / `-8.86%` trim (`R10`), **`-14.36%` p50 / `-17.77%` trim / `-14.36%` paired** (`4.6805 -> 4.0084 ms`, `R11-1`).

3. **Pass Hygiene & Falsified Candidates Rejected:**
   - Narrowed `@group(0)` bindings `4` (`slopeTex`) and `6` (`linearSampler`) in `pass.ts` from `VERTEX | FRAGMENT` to `FRAGMENT`-only (neither is referenced in `vs`, `vsPrepass`, or `vsPrepassFar`).
   - Added missing `pass` / `ctx.encoder` / `colorView` / `depthView` / `ring` / `view` / `origin` / `frameUniforms` early return guards in `TerrainPass.prepass()` and `TerrainPass.encode()`.
   - **Explicitly rejected candidates (`< 5%` incremental speedup or `< 99.99%` Metal 3 parity):**
     - `TER_HAS_WATER` in fragment shader (`99.9759%–99.9898% <= 1e-3`, misses strict `99.99%`).
     - Half-precision `surfaceHeightBlend` / `N,V,H` / `exp2(log2(...))` lighting approximations (`95.8%–99.98%`, fails strict parity).
     - `nearPatchB -> gMid` noise cache without gating (`99.7097%`, `maxAbsDiff = 0.023925`).
     - Prepass `tapB` skip alone (`-0.96%` / `-1.03%`, `< 5%`) and prepass `noNorm` (`97.6562%`, fails `99.99%`).
     - `surfaceSampleLayer` 3-axis loop isolated over `snowOnly` (`-0.80%` to `-3.90%` incremental over `snowOnly`, `< 5%`).
     - `s0..s3` dynamic select loop (`+6.04%` regression on near flat).

## Verification & Measurements

All GPU verification and browser suites ran on the `0837cd3ca` rebase (0 files touched in `packages/render/src/terrain/` in `0837cd3ca..0483e49b3e4`), followed by final rebase onto `origin/main` (`0483e49b3e4`) and full post-log static/node/build verification:
- **Live Metal 3 & Pure-`f32` Baseline Parity (`verify-terrain-live.mjs` comparing live `buildTerrainShaderWgsl(true/false)` vs `origin/main`):**
  - Metal 3 `shader-f16` + `f32` (`12/12` cases: `1440p` & `1080p` `fs`, `steepSnow`, `wetCaps`, `fsM1`, `fsSurfacesFar`, `fsPrepass`, `fsPrepassFar`): **all `12/12` `pctWithin1e3: 100`, `maxAbsDiff: 0`, `nanCount: 0`, `gpuErrors: []`**.
  - SwiftShader (`3/3` `f32` cases): **`pctWithin1e3: 100`, `maxAbsDiff: 0`, `nanCount: 0`, `gpuErrors: []`**.
- **Sequential Chromium Browser WebGPU Suites (`pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism`):**
  - `src/terrain/pass.browser.test.ts`: **18/18 PASS** (`0/9216` golden diff, `2/9216` seam diff, CPU `total=0.280 ms`)
  - `src/terrain/surfaces-wiring.browser.test.ts`: **3/3 PASS**
  - `src/terrain/water-glint.browser.test.ts`: **3/3 PASS**
  - `src/terrain/ocean-seam.browser.test.ts`: **3/3 PASS**
  - `src/terrain/oneill-native.browser.test.ts`: **2/2 PASS**
  - `src/terrain/queue.browser.test.ts`: **1/1 PASS**
  - `src/terrain/materials/materials.browser.test.ts`: **2/2 PASS**
  - `src/wgsl/wgsl-compile.browser.test.ts`: **1/1 PASS**
- **Added Deterministic Node Tests (`packages/render/src/terrain/pass-lifecycle.test.ts`):**
  - Verified both `f32` and `f16` `buildTerrainShaderWgsl` outputs (`TER_HAS_WATER`, `!TER_HAS_WATER || r >= waterLevel`, `TER_HAS_WATER && TER_HAS_SUPPRESS`, `TER_HAS_WINDOW_CUTOUT` cutout guard, and mutually exclusive `if / else` for `sSnow`).
  - Verified `FRAGMENT`-only binding visibility on `slopeTex` (`binding 4`) and `linearSampler` (`binding 6`), zero-`writeBuffer` early guards on missing pass/views, and dynamic `vertex.constants` specialization across dry/wet, open/caps, `prepass`, `prepass.far`, `surfaces`, `surfaces.far`, and `M1`.
- **Post-Log Checks on final rebased commit:** `biome check`, `tsc --noEmit`, `--repeats 25` on `src/terrain/pass-lifecycle.test.ts`, full `@arcward/render` node suite, `tools/check`, `@arcward/tool-check`, and `@arcward/web` Vite build (verified `RC=0` before push).
