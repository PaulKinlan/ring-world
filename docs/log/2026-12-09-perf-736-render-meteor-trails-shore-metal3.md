# Phase-4 Real Apple Metal 3 Profiling & Optimization: `MeteorShowerPass`, `SkyTrailsPass`, `ShoreGlowPass`

- **Date:** 2026-12-09
- **Tool / Model:** Antigravity (`[antigravity gemini-flash-next]`)
- **Branch:** `antigravity/perf-736-render-meteor-trails-shore-metal3`
- **Issue Refs:** `Refs #736, #2280`

## Summary

Profiled `MeteorShowerPass` (`order 350`), `SkyTrailsPass` (`order 348`), and `ShoreGlowPass` (`order 290`) on real Apple Metal 3 hardware (`apple metal-3`, `shader-f16: true`, `timestamp-query: true`, `2560x1440` and `1920x1080`) using clock-locked interleaved ABBA microbenchmarks and `rgba16float` pixel parity checks.

- **`ShoreGlowPass` (`packages/render/src/shore-glow/`):** Replaced the 3-vertex fullscreen triangle with a conservative near-plane-clipped 6-vertex AABB bounding quad in `vs()` plus `@interpolate(flat) farZ` early-out in `fs()` so sky and `> maxDistM` (`> 700 m`) pixels are culled before rasterization or `unprojectReversedZ(...)`. Delivers **`-6.25%` to `-60.18%`** (`p10`, **`100.000000%` bit-exact parity `bitDiffs = 0, maxAbs = 0, 0 NaNs`**) across `1440p` and `1080p` views. Rejects `f16` fragment math (`-0.32%..-1.93%`, `99.73%..99.87%` parity). Also removes `lastEncodeCpuMs` / raw `performance.now()` from `encode()`, adds missing `ctx` target/view/uniform guards, adds 5-arg `applySharedColorViewport` inside nested `try/finally` on standalone `beginRenderPass`, and migrates `pass.browser.test.ts` to `@arcward/perfkit` `measureBudget`.
- **`MeteorShowerPass` (`packages/render/src/meteor-shower/`):** Real Metal 3 baseline is already `0.0071–0.0099 ms` (`1440p`) and `0.0044–0.0058 ms` (`1080p`). Both removing `textureDimensions(depthTex, 0)` from `vs()` (`0.00%`) and hardware `depthCompare: 'greater-equal'` (`+20.69%..+33.80%` coalesced, `+61.02%..+92.31%` standalone) offered no win, so `meteors.wgsl` is left untouched (Pareto-optimal). Upgraded coalesced & standalone `applySharedColorViewport` to 5 args (`internalWidth`/`internalHeight` with `ctx.width`/`ctx.height` fallback) and narrowed `storageBuffer` uploads to `packed.instances * METEOR_NODE_FLOATS`.
- **`SkyTrailsPass` (`packages/render/src/sky-trails/`):** Real Metal 3 baseline is already `0.0091–0.0128 ms` (`1440p`) and `0.0058–0.0070 ms` (`1080p`). Hardware `depthCompare: 'greater-equal'` regressed (`0.00%..+13.19%` coalesced, `+52.86%..+93.13%` standalone), so shader logic is untouched (Pareto-optimal). Scrubbed external IP wording from comments in `trails.wgsl`, `trails.ts`, and `pass.ts`, upgraded coalesced & standalone `applySharedColorViewport` to 5 args, and narrowed `storageBuffer` uploads to `packed.instances * SKY_TRAIL_NODE_FLOATS`.

## Real Apple Metal 3 Measurements

Environment: Headless Chromium WebGPU (`apple metal-3`, `hasF16: true`, `hasTimestamp: true`, `errors: []`). Clock-locked interleaved ABBA (`[0, 1, 1, 0]` / `[1, 0, 0, 1]`) with warmup pass and `rgba16float` pixel readback parity.

### 1. `ShoreGlowPass` X-Ray & Ablation (R1 / R3 / R4 / R5)

- **R1 X-Ray (`coast_mixed_1440p`):**
  - Baseline (`sgBase`): `p10 = 0.1233 ms`, `p50 = 0.2727 ms` (`490,858` lit coastal pixels)
  - Depth + unproject + `worldH` filter only (`xrayDepthOnly`): `p10 = 0.0956 ms`, `p50 = 0.2228 ms`
  - Empty additive fullscreen pass (`xrayEmpty`): `p10 = 0.0617 ms`, `p50 = 0.1556 ms` (~50% ROP/blend floor)
- **R3 Depth Mode Ablation (`sky_dominant_1440p`):**
  - Attaching `depthReadOnly: true` (`bboxHwz`) `p10 = 0.2166 ms` (`-7.67%` vs `0.2346 ms`) was slower than depthless AABB-quad (`bboxDepthless`) `p10 = 0.1896 ms` (`-10.69%` vs `0.2123 ms`) because Metal 3 TBDR avoids loading an extra depth attachment when the vertex bounding quad + fragment `depth` load handles occlusion.
- **R4 Final Pure-`f32` `sgBboxZfar` vs `origin/main` Baseline (`BATCH=8, N_FRAMES=24`):**

| Scene | `base` `p10` (ms) | `sgBboxZfar` `p10` (ms) | `delta p10` | `base` `p50` (ms) | `sgBboxZfar` `p50` (ms) | `delta p50` | `rgba16float` Parity |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `coast_mixed_1440p` | `0.1202` | `0.1110` | **`-7.65%`** | `0.2663` | `0.2562` | `-3.79%` | `100.000000%` (`bitDiffs=0`, `maxAbs=0`, `0` NaN) |
| `sky_dominant_1440p` | `0.1124` | `0.0918` | **`-18.33%`** | `0.2370` | `0.2161` | **`-8.82%`** | `100.000000%` (`bitDiffs=0`, `maxAbs=0`, `0` NaN) |
| `high_fly_1440p` | `0.0959` | `0.0473` | **`-50.68%`** | `0.1444` | `0.1374` | `-4.85%` | `100.000000%` (`bitDiffs=0`, `maxAbs=0`, `0` NaN) |
| `overland_far_1440p` | `0.0683` | `0.0272` | **`-60.18%`** | `0.1145` | `0.0744` | **`-35.02%`** | `100.000000%` (`bitDiffs=0`, `maxAbs=0`, `0` NaN) |
| `coast_mixed_1080p` | `0.0688` | `0.0645` | **`-6.25%`** | `0.1527` | `0.1479` | `-3.14%` | `100.000000%` (`bitDiffs=0`, `maxAbs=0`, `0` NaN) |

- **R5 `f16` ALU Ablation (Rejected):**
  - `coast_mixed_1440p`: `0.1062 -> 0.1057 ms` (`-0.47%`), `99.8538%` (`5,391` px `> 1e-3`, `maxAbs=0.002686`)
  - `close_coast_1440p`: `0.1608 -> 0.1577 ms` (`-1.93%`), `99.7262%` (`10,095` px `> 1e-3`, `maxAbs=0.002686`)
  - `coast_mixed_1080p`: `0.0616 -> 0.0614 ms` (`-0.32%`), `99.8662%` (`2,775` px `> 1e-3`, `maxAbs=0.002441`)
  - Fails both `>= 5%` gain and `>= 99.99%` parity -> reverted (`0` `f16` churn).

### 2. `MeteorShowerPass` & `SkyTrailsPass` Pareto Verification (R1 / R2)

- **`MeteorShowerPass` (`16` streaks, `224` verts):**
  - R1 Standalone `noVsTex`: `0.0457 -> 0.0457 ms` (`0.00%` `1440p normal`); warmed `base = 0.0099 ms` (`1440p normal`), `0.0117 ms` (`1440p heavy`), `0.0058 ms` (`1080p normal`); standalone `hwKeepVsDim` / `hwNoBgl` `+61.02%..+92.31%`.
  - R2 Coalesced `depthReadOnly: true` (`base` vs `hwKeepVsDim`):
    - `normal_1440p`: `0.0071 -> 0.0095 ms` (`+33.80%`)
    - `heavy_1440p`: `0.0087 -> 0.0105 ms` (`+20.69%`)
    - `normal_1080p`: `0.0044 -> 0.0055 ms` (`+25.00%`)
- **`SkyTrailsPass` (`16` trails, `288` verts):**
  - R1 Standalone `noVsTex`: `0.0558 -> 0.0558 ms` (`0.00%` `1440p normal`); warmed `base = 0.0120 ms` (`1440p normal`), `0.0159 ms` (`1440p heavy`), `0.0070 ms` (`1080p normal`); standalone `hwKeepVsDim` / `hwNoBgl` `+52.86%..+93.13%`.
  - R2 Coalesced `depthReadOnly: true` (`base` vs `hwKeepVsDim`):
    - `normal_1440p`: `0.0091 -> 0.0103 ms` (`+13.19%`)
    - `heavy_1440p`: `0.0128 -> 0.0128 ms` (`0.00%`)
    - `normal_1080p`: `0.0058 -> 0.0061 ms` (`+5.17%`)

## Checks & Tests

- `./node_modules/.bin/biome check --write` on `packages/render/src/{meteor-shower,sky-trails,shore-glow}` and log: clean
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: 0 errors
- `--project node`: `src/meteor-shower/pass.test.ts` (4/4), `src/sky-trails/pass.test.ts` (4/4), `src/shore-glow/pass.test.ts` (5/5) — 13/13 PASS
- `--project chromium-isolated --no-file-parallelism` on Apple Metal 3: `src/shore-glow/pass.browser.test.ts` (2/2, `frameMs=0.790 normalisedMs=0.790`), `src/meteor-shower/pass.browser.test.ts` (1/1), `src/sky-trails/pass.browser.test.ts` (1/1), `src/wgsl/wgsl-compile.browser.test.ts` (1/1) — 4/4 files (5/5 tests) PASS in `2.47s`, `0` errors
- `node tools/check/src/cli.ts`: 17/17 PASS (including `pr-quality-guards`)
- `(cd apps/web && ../../node_modules/.bin/vite build)`: PASS (`1869` modules)
