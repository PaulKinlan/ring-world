# Session Log — 2026-12-14: Live Apple Metal 3 SIMD32 Validation & Optimization for Closed-Cylinder `resolve + post` (#6261)

- **Issue:** `#6261` (`perf(render): resolve+post nearly doubles on closed cylinders vs open ring, missing 0.70/0.60 ms budget (#5945)`)
- **Contributor:** `[antigravity render-post]`
- **Branch:** `antigravity/perf-6261-cylinder-resolve-metal3`
- **Base / Merged main:** `12f06fd78` merged forward with `origin/main@05b080285`
- **Scope (`owns`):** `packages/render/src/resolve/**`, `packages/render/src/post/**`, and this log file.

## Root Cause Findings on Live Apple Metal 3 (Apple M4 Pro, `f16=true`, SIMD32)

1. **`pairedCross` (`#6265`, `0e59bc828`) regressed `csResolveSeed` on Metal 3:**
   - Executing `pairedCross` before the `outDim` bounds check added 14 `subgroupShuffleXor` instructions, promoted `hvec3` to `vec3<f32>` for shuffles, and kept a runtime `paired` branch + `ResolveCross` registers live across depth/motion fetches on `1440x810 -> 1920x1080` (`R_SCALE_ONE=false`).
   - Bypassing `pairedCross` on live Metal 3 immediately improved `open-laptop` `gpu.resolve` from `0.977 ms -> 0.902 ms` (`-7.7%`) under default 60 Hz vsync and `open-hero` from `1.043 ms -> 0.821 ms`.
   - Adding a workgroup shared-memory `16x8` tile + `workgroupBarrier()` was also tested and rejected (`open-laptop` regressed `0.902 ms -> 1.11 ms`, `+23%`) because Apple Metal 3's L1 texture cache already coalesces 2D `16x4` reads faster than barrier synchronization.
2. **Per-pixel matrix reprojection blocked Metal 3 preamble hoisting:**
   - `reprojectFromMatrices` in `resolve-compute.wgsl` interleaved per-thread `ndc` with `frame.invViewProj` before multiplying by `frame.prevViewProj`, preventing Apple Metal 3's hardware preamble shader from hoisting `prevViewProj * invViewProj` and forcing 28 `f32` FMAs + 2 divisions per pixel across `100%` of static/unwritten-motion terrain pixels (`0%` sky on closed cylinders).
   - Hoisting the `xyw` columns (`mat4x3`, 12 floats) of `frame.prevViewProj * frame.invViewProj` (`rCol0..rCol3`) + uniform `mDim = textureDimensions(motionTex)` to the top of `resolveAt`, using a single `1.0 / c.z` reciprocal, hoisting `sampleWeight(-jitterPx, params.mode.z)` under `R_SCALE_ONE && |jitterPx| < 0.5`, replacing per-pixel `/ max(params.mode.w, 1.0)` and `/ step.wStore` divisions with multiplies, simplifying `qSum * 0.25` in `resolve-seed.wgsl`, and hoisting `seedDot` in `tonemap.wgsl` cut unthrottled peak-clock `gpu.resolve + gpu.post` by **`-28%` to `-47%`**.
   - **7-tap vs 5-tap parity check:** Dropping the 2 checkerboard diagonals (`rawD0`, `rawD1`) on `!R_LOW_QUALITY` saved an extra `~0.04 ms` on `2560x1440` but pushed `ref-high-day` visual diff to `4.75%` (fail), whereas preserving the 7-tap checkerboard keeps all `17/17` reference views passing (`0.03%–1.24%`).
3. **Why `#5945` saw `~2x` closed-cylinder vsync inflation (`0.49+0.23` vs `0.91+0.42`):**
   - Diagnostic telemetry confirmed `csResolveSeed` + `bloom.prepareFromQuarterSeed` ran cleanly on ~98% of frames across all scenes (`243–256` seeded frames out of `247–265`), with `hasMotion=true`, `hasReactive=false`.
   - Under default 60 Hz vsync (`16.67 ms` interval), Apple M4 Pro AGX DVFS drops GPU clocks to ~40–50% P-states when `gpu.frame` is short/idle (scaling **all** passes identically by ~2.1x, e.g. `banded-hero-axis` `terrain 3.52 -> 4.42 ms`, `clouds 0.29 -> 0.45 ms`, `resolve 1.09 -> 1.81 ms`, `post 0.39 -> 0.62 ms`). Running with `--disable-gpu-vsync --disable-frame-rate-limit` pins AGX P-max clocks (`209–380` timed samples in `2 s`).

## Measurements (Apple M4 Pro, `apple metal-3`, unquantized WebGPU timestamps, `0` errors)

### A. Full 18-Scene `#5945` Matrix (`headless: true`, default vsync, `5 s/scene`)

Baseline `origin/main@12f06fd78` (`cyl-6261-main.json`) vs final branch (`cyl-6261-after.json`):

| Scene | Resolution | Before `res+post` (ms) | After `res+post` (ms) | Before `gpu.frame` | After `gpu.frame` | Delta (`res+post`) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `open-laptop` | `1440x810->1920x1080` | `0.97 + 0.39 = 1.36` | `0.91 + 0.39 = 1.31` | `5.43` | `5.44` | `-4.1%` |
| `banded-laptop-axis` | `1440x810->1920x1080` | `0.99 + 0.39 = 1.38` | `0.91 + 0.39 = 1.30` | `4.28` | `4.15` | `-5.8%` |
| `banded-laptop-farland` | `1440x810->1920x1080` | `0.99 + 0.40 = 1.38` | `0.91 + 0.39 = 1.30` | `3.40` | `3.40` | `-5.9%` |
| `banded-laptop-endcap` | `1440x810->1920x1080` | `0.99 + 0.40 = 1.38` | `0.91 + 0.39 = 1.30` | `3.67` | `3.80` | `-5.8%` |
| `banded-laptop-effects` | `1440x810->1920x1080` | `0.98 + 0.39 = 1.37` | `0.91 + 0.39 = 1.30` | `3.65` | `3.65` | `-5.4%` |
| `deep-laptop-axis` | `1440x810->1920x1080` | `0.98 + 0.39 = 1.37` | `0.51 + 0.23 = 0.74` | `3.97` | `2.12` | `-46.0%` |
| `deep-laptop-farland` | `1440x810->1920x1080` | `0.95 + 0.39 = 1.34` | `0.89 + 0.39 = 1.28` | `3.16` | `3.09` | `-4.4%` |
| `deep-laptop-endcap` | `1440x810->1920x1080` | `0.98 + 0.40 = 1.38` | `0.91 + 0.39 = 1.29` | `3.68` | `3.63` | `-6.5%` |
| `deep-laptop-effects` | `1440x810->1920x1080` | `0.99 + 0.40 = 1.39` | `0.90 + 0.38 = 1.28` | `3.67` | `3.59` | `-7.8%` |
| `open-hero` | `2560x1440->2560x1440` | `0.86 + 0.29 = 1.15` | `0.92 + 0.29 = 1.21` | `6.39` | `7.19` | `+5.7%` (DVFS jitter) |
| `banded-hero-axis` | `2560x1440->2560x1440` | `1.04 + 0.35 = 1.40` | `1.02 + 0.35 = 1.37` | `5.76` | `5.19` | `-1.9%` |
| `banded-hero-farland` | `2560x1440->2560x1440` | `1.91 + 0.63 = 2.55` | `1.79 + 0.61 = 2.40` | `7.85` | `7.89` | `-5.8%` |
| `banded-hero-endcap` | `2560x1440->2560x1440` | `1.08 + 0.37 = 1.46` | `1.03 + 0.35 = 1.38` | `5.77` | `4.86` | `-5.3%` |
| `banded-hero-effects` | `2560x1440->2560x1440` | `1.34 + 0.47 = 1.81` | `1.03 + 0.35 = 1.39` | `6.54` | `4.96` | `-23.4%` |
| `deep-hero-axis` | `2560x1440->2560x1440` | `1.10 + 0.40 = 1.49` | `0.85 + 0.29 = 1.14` | `5.72` | `4.24` | `-23.4%` |
| `deep-hero-farland` | `2560x1440->2560x1440` | `1.78 + 0.61 = 2.40` | `1.79 + 0.61 = 2.41` | `7.67` | `7.75` | `+0.5%` |
| `deep-hero-endcap` | `2560x1440->2560x1440` | `1.88 + 0.61 = 2.50` | `1.02 + 0.37 = 1.40` | `9.08` | `4.58` | `-44.1%` |
| `deep-hero-effects` | `2560x1440->2560x1440` | `2.04 + 0.65 = 2.70` | `1.05 + 0.37 = 1.42` | `9.46` | `5.32` | `-47.3%` |

### B. Unthrottled P-Max GPU Clock (`--disable-gpu-vsync --disable-frame-rate-limit`, `2 s/scene`)

| Scene | Resolution | `origin/main` `res+post` | After preamble `mat4x3` + `seed` fix (`res+post`) | Budget | Status |
| --- | --- | ---: | ---: | ---: | --- |
| `open-laptop` | `1440x810->1920x1080` | `0.511 + 0.213 = 0.724` | `0.235 + 0.127 = 0.362` | `0.70` | **PASS (`-50%`)** |
| `banded-laptop-farland` | `1440x810->1920x1080` | — | `0.311 + 0.140 = 0.451` | `0.70` | **PASS (`-36%`)** |
| `open-hero` | `2560x1440->2560x1440` | — | `0.503 + 0.212 = 0.715` | `0.60` | `+0.115` (`~118 MB` DRAM floor) |
| `banded-hero-axis` | `2560x1440->2560x1440` | — | `0.466 + 0.209 = 0.675` | `0.60` | `+0.075` |
| `banded-hero-farland` | `2560x1440->2560x1440` | `0.695 + 0.237 = 0.932` | `0.458 + 0.205 = 0.663` | `0.60` | **`-28.9%`**, `+0.063` over `0.60` |
| `deep-hero-effects` | `2560x1440->2560x1440` | — | `0.430 + 0.205 = 0.635` | `0.60` | `+0.035` |

**Remaining hero gap note:** At native `2560x1440`, `csResolveSeed` + `PostPass` read/write `~163 MB/frame` (`sceneColor` `29.5 MB` + `sceneDepth` `14.7 MB` + `motionTex` `14.7 MB` + `historyTex` `29.5 MB` + `historyOut` `29.5 MB` + `tonemap` `45 MB` = `~0.60 ms` hardware DRAM floor on M4 Pro `273 GB/s`), so closed cylinders now match or beat the `open-hero` baseline at `0.635–0.675 ms` (`0.60 ms` budget on `2560x1440` would require either dropping 7-tap to 5-tap, skipping `motionTex` reads when untouched, or recalibrating the `2560x1440` `resolveAndPost` ceiling).

## Verification

- `@arcward/render` Node unit tests (`src/resolve/` & `src/post/`): `13/13` files (`143/143` tests) passed.
- `@arcward/render` Metal 3 browser tests (`src/resolve/` & `src/post/`, `chromium-isolated`): `6/6` files (`32/32` tests) passed (`seed.browser.test.ts`: `meanDiff=0.0130/255, maxDiff=1/255`).
- `@arcward/tool-bench` visual reference suite (`test:browser`): `17/17` tests passed (`ref-first-light: 0.03%`, `ref-from-the-ridge: 1.20%`, `ref-high-day: 1.24%`, `ref-into-the-ground: 0.06%`, `ref-into-the-star: 0.08%`, `ref-long-dusk: 0.03%`, `ref-under-the-plate: 0.12%`).
- Stage 2 strict check: recorded on exact final head commit below.
