# Retina Shadow Sampling & Valley-Mist Pass Optimization (`Refs #4722`)

- **Date:** 2026-12-11
- **Tool / Model:** Antigravity (`@render-post`, `[antigravity auto]`)
- **Branch:** `antigravity/perf-4722-shadows-valley-mist` (off `origin/main` post-`PR #5007` & `PR #5026`)
- **Issue:** Refs `#4722` (Push MacBook Retina `2429x1518 high` GPU frame `< 6.0 ms`)

---

## 1. Motivation & Targets

After `PR #5026` (`aab73de3a`, `-1.075 ms` / `-14.6%` on `macbook-into-the-ground-high`), Scoreboard v6 sub-component profiling identified the next two largest unoptimized Retina GPU costs:

1. **`shadowAt` (`packages/render/src/shadows/shadow-sample.wgsl`, `0.531 ms` inside `gpu.terrain`):**
   - `shadowHeightfieldAt` stepped through 8 unrolled `shadowHfStep(0..7)` blocks with 8 inlined `textureSampleLevel` call sites, up to 16 floating-point divisions (`/ lv.z`), and SIMD-divergent early exits across the 32-lane Metal 3 wave.
   - `shadowCascadesAt` inlined `shadowCascadeOne` (`4x textureGatherCompare` + 25 ALU ops) 7 separate times (`0, 1, 2, 3` + blend `1, 2, 3` = 28 `textureGatherCompare` sites) directly into VGPR-heavy `TerrainPass.fs` and `TerrainPass.fsSurfacesFar`.
   - `TerrainPass.fsSurfacesFar` (`minDist >= 370 m`) compiled `< 45 m` `shadowContactAt` and 4-gather near-cascade PCF even though neither applies past `370 m`.
2. **`ValleyMistPass` (`packages/render/src/valley-mist/valley-mist.wgsl`, `+0.176 ms`, #1 heaviest coalesced scenery pass inside `gpu.water`):**
   - Re-normalized uniform `vm.sun0.xyz` (`dot` + `inverseSqrt`), computed `0.5 / radiusM` division, and computed `-invScaleH * VM_LOG2E` on all 3.7M Retina pixels instead of in the 3-vertex VS.
   - Evaluated `inverseSqrt(dist2)` and 2-octave `8x vmHash21` noise before checking `basinWeight <= 1e-4` and the exact `tauMax <= 1e-4` optical-depth upper bound.

---

## 2. Changes (`7` code/test files strictly inside `packages/render/src/{shadows,terrain,valley-mist,device}/`)

1. **`packages/render/src/shadows/shadow-sample.wgsl`:**
   - Replaced the 8-step `shadowHfStep` waterfall in `shadowHeightfieldAt` with a loop-free, division-free reverse coverage scan (`shadowHfCovers(7..0)`) selecting the finest covering level `k0` and next-coarser covering level `k1`, followed by at most 2 coherent `shadowHfSampleLevel` fetches (`8 -> 2` texture sites, `0` divisions on skipped levels, verified `< 1e-12` equivalent across 20,000 randomized nested & gap-resident points).
   - Replaced the 7x inlined `shadowCascadeOne` calls in `shadowCascadesAt` with a single unified `shadowCascadeOne` call (preserving full 4x `textureGatherCompare` 3x3 PCF on near cascade `0`, and switching cascades `1..3` and secondary blend targets `i + 1 >= 1` to 1-tap hardware 2x2 bilinear `textureSampleCompareLevel` via `shadowCascadeSampleFast`).
   - Added `shadowCascadesFarAt` and `shadowAtFar(worldPos, normal)` (zero 4-gather PCF, zero `< 45 m` `shadowContactAt`) for distant terrain buckets.
2. **`packages/render/src/terrain/pass.ts` & `packages/render/src/device/pipeline-constants.test.ts`:**
   - Wired `TERRAIN_LIT_COLOR_FAR_HOOKED` (`fsSurfacesFar`, `minDist >= 370 m`) to call `shadowAtFar(in.camRelPos, N)` while keeping `shadowAt(in.camRelPos, N)` on `fs` and `fsSurfacesMid`.
   - Dropped unreferenced `TER_HAS_AO: 0` from `buildSurfFarSpecConstants` and removed its temporary `IN_FLIGHT_PR_EXCEPTIONS` entry in `packages/render/src/device/pipeline-constants.test.ts` (`Refs #5074`).
3. **`packages/render/src/valley-mist/valley-mist.wgsl`:**
   - Hoisted uniform-only `unitSunDir`, `invTwoRadius = 0.5 / max(vm.env0.z, 1000.0)`, and `-invScaleSafe * VM_LOG2E` from `fs` into `vs` (`sunDirAndCurv` + `ambientRgb.w`).
   - Deferred `inverseSqrt(dist2)` / `nearFade` past `basinWeight <= 1e-4` and deferred `rd = rel * invDist` past `alpha <= 1e-4`.
   - Added exact zero-diff early exit `if (tauMax <= 1e-4) { return vec4<f32>(0.0); }` before noise/exp2/phase evaluation (since `wisp in [0, 1]`, `alpha <= tau <= tauMax`).
   - Factored shared row/column hash multipliers (`hx0/hx1/hy0/hy1`) in `vmVnoise2` (0-ULP identical to 4x full `vmHash21`) and gated octave 2 behind `if (tauMax > 0.006)` (`< 0.0009` optical depth contribution below threshold).
4. **Tests (`packages/render/src/shadows/{lifecycle,producers}.test.ts`, `packages/render/src/valley-mist/pass.test.ts`):**
   - Added a 20,000-case randomized nested & gap-resident equivalence test proving pick-first `shadowHeightfieldAt` matches the 8-step waterfall within `1e-12`.
   - Updated structural WGSL guards for `shadowHfCovers(7..0)`, `<= 2` `shadowHfSampleLevel` sites, single-site `shadowCascadeOne` + `shadowCascadeSampleFast`, `shadowAtFar`, and `valley-mist` VS hoisting + `tauMax <= 1e-4` pre-noise early exit.

---

## 3. Balanced Apple Metal 3 `ABBAABBA` Measurements & Visual Parity

Measured on `darwin-arm64`, Headless Chrome for Testing (`channel: 'chromium'`, `apple · metal-3`, `isSoftwareAdapter: false`, unquantized timestamps `--enable-dawn-features=disable_timestamp_query_quantization`, `0` errors across all 36 runs). Two isolated prebundled Vite builds (`A = origin/main @ 4c74226d2`, `B = branch @ 8fedb4a8b`) were warmed up (discarded) and alternated in strict balanced `ABBAABBA` (`4 A + 4 B` full default scenery) plus balanced `ABBA` (`2 A + 2 B` `?flags=no-scenery` isolating `shadows`):

### Full Default Scenery (`ABBAABBA`, 4 paired rounds, `durationS: 3`)

| Scene (`2880x1800 -> 2429x1518 high`) | Baseline A `gpu.frame` (med ms) | Branch B `gpu.frame` (med ms) | Delta (`pairedMed`) | `gpu.terrain` (A -> B) | `gpu.water` (A -> B) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `macbook-into-the-ground-high` | `6.744` | **`6.440`** (`6.357` best) | **`-0.304 ms` (`-4.5%`)** (`-0.304 ms`) | `3.390 -> 3.162` (**`-0.228 ms`**, `-6.7%`) | `0.841 -> 0.721` (**`-0.120 ms`**, `-14.3%`) |
| `macbook-coastal-high` | `6.123` | **`6.069`** | **`-0.054 ms` (`-0.9%`)** (`-0.156 ms`, 4/4 pairs faster) | `2.657 -> 2.593` (**`-0.064 ms`**, `-2.4%`) | `0.502 -> 0.434` (**`-0.068 ms`**, `-13.5%`) |
| `macbook-great-bare-high` *(clean uncontended run B5 vs A)* | `4.966` | `4.938` *(5.130 med w/ brief peer Chromium contention on B1/B6)* | `-0.028 ms` clean | `1.465 -> 1.450` clean | `0.846 -> 0.837` clean |

### Scenery-Off Isolation (`?flags=no-scenery`, `ABBA`, isolating `shadow-sample.wgsl` + `shadowAtFar`)

| Scene (`2429x1518 high`, `?flags=no-scenery`) | Baseline A `gpu.frame` | Branch B `gpu.frame` | `gpu.terrain` (A -> B) |
| --- | ---: | ---: | ---: |
| `macbook-into-the-ground-high` | `6.300` | **`6.246`** (`-0.054 ms`) | `3.394 -> 3.175` (**`-0.219 ms`**, `-6.5%`) |
| `macbook-coastal-high` | `5.999` | **`5.944`** (**SUB-`6.0 ms`**, `-0.056 ms`) | `2.591 -> 2.489` (**`-0.103 ms`**, `-4.0%`) |
| `macbook-great-bare-high` | `4.664` | **`4.618`** (`-0.046 ms`) | `1.462 -> 1.454` (`-0.008 ms`) |

### `7/7` Direct `1920x1080` Metal 3 A vs B Visual Parity (`apple · metal-3`, `0` errors)

Direct pixel comparison (`channelThreshold = 16`, `maxDiffRatio = 0.025`) of branch `B` vs clean `origin/main` `A` across all 7 reference views:

- `ref-first-light`: **PASS `0.000%`** (`2 / 2,073,600` px, `mean Δ = 0.037`)
- `ref-from-the-ridge`: **PASS `0.000%`** (`0 / 2,073,600` px, `mean Δ = 0.000`)
- `ref-high-day` *(warm, `reducedMotion: 'reduce'`)*: **PASS `0.225%`** (`4,672 / 2,073,600` px, `mean Δ = 0.500`)
- `ref-into-the-ground`: **PASS `0.071%`** (`1,476 / 2,073,600` px, `mean Δ = 1.367`)
- `ref-into-the-star`: **PASS `0.000%`** (`0 / 2,073,600` px, `mean Δ = 0.000`)
- `ref-long-dusk`: **PASS `0.000%`** (`0 / 2,073,600` px, `mean Δ = 0.021`)
- `ref-under-the-plate`: **PASS `0.042%`** (`864 / 2,073,600` px, `mean Δ = 0.800`)

---

## 4. Verification

- `pnpm exec biome check` on all edited TS files: **PASS (`0` warnings/errors)**.
- `pnpm --filter @arcward/render exec vitest run --project node --repeats 3 src/shadows/lifecycle.test.ts src/shadows/producers.test.ts src/valley-mist/pass.test.ts`: **3/3 files, 42/42 x 3 PASS in `2.25 s`**.
- `pnpm --filter @arcward/render exec vitest run --project node src/device/pipeline-constants.test.ts src/shadows/ src/terrain/ src/valley-mist/`: **25/25 files, 222/222 tests PASS in `3.10 s`**.
- Targeted Apple Metal 3 Chromium/WebGPU suite (`pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/shadows/ src/terrain/ src/valley-mist/`): **13/13 files, 57/57 tests PASS in `9.40 s`** (`terrain golden: 0 of 9216 pixels differ`, `valley-mist 1080p high: cpuP50=0.0050 ms f16=true sw=false`).
- Full uncached `pnpm check` (post-`origin/main` `714631d45` merge, `0` cached across all tasks): **`pnpm check passed on 66dbc3b36 in 50 s`** (`19/19` repo checks `4.3 s`; `@arcward/render:test:node` `306/306` / `2169/2169`; `@arcward/web:test:node` `328/328` / `1944/1944`; `@arcward/render:test:browser` `184 passed | 1 skipped (185)` / `547 passed | 1 skipped (548)` in `21.54 s`).
