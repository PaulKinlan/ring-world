# 2026-12-15 — V2 Terrain Tile Generation Hill-Climbing (#6678)

- **Issue:** #6678 (`Refs #5376, #5374`)
- **Pull Request:** #6679
- **Branch:** `antigravity/perf-worldgen-terrain-v2`
- **Owner:** `antigravity m4-bundle`
- **Scope:** `packages/worldgen/src/terrain/**` + `docs/log/2026-12-15-perf-worldgen-terrain-v2.md`

## Baseline vs. After Measurements (Pure Node, 0 Chromium)

### 1. Official Vitest Benchmark (`pnpm --filter @arcward/worldgen exec vitest bench --run --project "node (bench)" src/terrain/terrain.bench.ts`)

| Benchmark | Baseline Pure-TS | New Pure-TS | Pure-TS Speedup | Baseline WASM | New WASM (mean / min) | WASM Speedup | vs. V1 WASM (`tile-*`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `v2-tile-L0(great)` | `17,357.5 us` | `2,209.6 us` | **`7.86x` (`-87.3%`)** | `475.9 us` | **`273.0 us` / `240.5 us`** | **`1.74x` (`-42.6%`; min `1.98x`)** | **`22.0%` faster** than V1 `350.2 us` |
| `v2-tile-L2(great)` | `16,637.7 us` | `2,208.7 us` | **`7.53x` (`-86.7%`)** | `430.4 us` | **`249.4 us` / `218.3 us`** | **`1.73x` (`-42.1%`; min `1.97x`)** | **`26.4%` faster** than V1 `338.8 us` |
| `v2-tile-L4(small)` | `15,560.6 us` | `1,835.6 us` | **`8.48x` (`-88.2%`)** | `432.1 us` | **`278.3 us` / `243.6 us`** | **`1.55x` (`-35.6%`; min `1.77x`)** | **`3.4%` faster** than V1 `288.1 us` |

### 2. Warm Standalone Node & Kernel Sub-Phase Breakdown

| Measurement | Baseline | After (med / min) | Speedup / Notes |
| --- | ---: | ---: | --- |
| `great L0` `generateTile` (WASM) | `~476 us` | `261.1 us` / `259.6 us` | `1.82x` end-to-end |
| `great L2` `generateTile` (WASM) | `~430 us` | `240.5 us` / `234.6 us` | `1.79x` end-to-end |
| `small L4` `generateTile` (WASM) | `~432 us` | `245.8 us` / `239.4 us` | `1.76x` end-to-end |
| `great L0` `fillTileBaseHeightsV2Wasm` (`oct=12`) | `438.4 us` | `222.0 us` / `219.7 us` | **`1.97x` (`2.00x` min)** kernel speedup |
| `great L0` `generateTileTs` (pure TS) | `17,357.5 us` | `1,206.5 us` / `1,200.5 us` | **`14.39x`** standalone pure-TS |
| `small L4` `generateTileTs` (pure TS) | `15,560.6 us` | `952.9 us` / `927.0 us` | **`16.33x`** standalone pure-TS |
| `amber-tuned L0` 20-tile diverse avg (WASM) | — | `263.0 us/tile` (`5,259.0 us / 20`) | Covers uniform, terraced, ridged & blended tiles |
| `v2.test.ts` 200-tile diverse `small L0` batch vs V1 | `+0.08..0.15 ms` | **`-0.0806 ms`** (`v2=0.3416 ms` vs `v1=0.4223 ms`) | V2 is now **`19.1%` faster than V1** (`+0.15 ms` budget) |
| `prepareTileAxesV2Ts` (`dcosBatch(71)`) | `~8 us` | `1.0 us` | Single batched `dcosBatch(71)` replaces 71 scalar crossings |
| `fillTileProvinceV2` (`great L0` uniform) | `~95 us` | `0.2 us` | Exact triangle-inequality sub-rect BBox fast path |
| `fillTileProvinceV2` (`small L4` quad junction) | `~127 us` | `45.3 us` | Register-only unrolled 2..4 active-site Voronoi blend |

### 3. Design 70 Binary & Memory Residency Audit (`terrain-v2-kernel.wasm`)

| Metric | Baseline | After | Verdict |
| --- | ---: | ---: | --- |
| Raw `.wasm` size | `4,096 B` | **`4,078 B`** (`<= 4,096 B`) | PASS (`-18 B`) |
| Linear memory pages (`init/max`) | `14/14` (`896 KiB/worker`) | **`4/4` (`256 KiB/worker`)** | **`-71.4%` (`-640 KiB/worker`)** |
| Total `@arcward/worldgen` WASM residency | `388` pages (`24.25 MiB`) | **`378` pages (`23.63 MiB`)** | Drops out of top-10 residency table |
| WASM imports | `0` | **`0`** | PASS |
| SIMD opcode set | Fixed-Width `v128` (`0` Relaxed) | **Fixed-Width `v128` (`0` Relaxed)** | PASS (`wasm-simd-fallback`) |
| Cold compile / `N_amort` / decision | `0.03 ms` / `1` / `WAT_KEEP` | **`0.023 ms` / `1` / `WAT_KEEP`** | PASS |

## What Changed

1. **Stage 0 Pure-TS & Shared Host Acceleration (`tile-base-v2-province.ts`, `tile-base-v2-talus-ts.ts`, `tile-base-v2-ts.ts`, `tile.ts`):**
   - Added exact up-to-2x2 province-cell sub-rectangle triangle-inequality classification in `fillTileProvinceV2` (`tile-base-v2-province.ts`): when all sub-rects resolve to one style with `dSecC - dMinC > BLEND_W + (dx + dy) + 1e-9`, the entire `71x71` province grid collapses to uniform constants in `~0.2 us`.
   - Added register-only unrolled 2..4 active-site Voronoi blending (`fillSubRectSmallActive`) preserving ascending `k` weight accumulation order for `0-ULP` parity (`small L4` quad junction `~127 us -> 45.3 us`), with general `actN >= 5` and coarse multi-cell fallback in `tile-base-v2-talus-ts.ts`.
   - Batched all 71 row macro-builder cosine terms via `@arcward/detmath`'s `dcosBatch(71)` in `prepareTileAxesV2Ts` (eliminating 71 scalar `evalBuilderRowTerms` / WASM crossings while preserving exact non-finite fallback parity).
   - Upgraded `tile-base-v2-ts.ts` to row-cached separable Perlin accumulation (`fillRowGradCache71`), cell-cached warped octave evaluation, shared `fillTileProvinceV2` + `applyTerraceBatchV2`, and local hoisted module-binding aliases (cutting Vitest getter overhead and accelerating pure-TS `7.5x–8.5x` in Vitest / `14x–16x` standalone).
2. **Design 70 `f64x2` / `f32x4` Fixed-Width `v128` SIMD Kernel (`terrain-v2-kernel.wat`, `terrain-v2-kernel.wasm`, `bytes.ts`, `v2-runtime.ts`):**
   - Shrank linear memory from `14/14` pages (`896 KiB`) to **`4/4` pages (`256 KiB`)** by keeping 72-column 16B-aligned working grids in pages 0..3 and staging optional terrace entries on JS-side reusable buffers (`tile-base-v2-talus-ts.ts`).
   - Vectorized separable octave accumulation (`$accumOctaves72`) in 2-column-wide `f64x2` SIMD with **shared geometry across paired fields** (evaluating `tx`, `fade(tx)`, `fxI`, `x1I`, `rowTy`, `fade(ty)`, `rowFyI` once per octave for both `wX+wY` warp fields and `fbm+smoothRidged` fine octaves `[2, octaveEnd)`).
   - Implemented double-buffered `LINE_A` / `LINE_B` gradient-row pointer swapping (`0` copies when `fyI === prevY1I`), adjacent-column `hx0 === prevHx1` hash reuse (`~3.8x` fewer lattice hashes on fine octaves), and pre-multiplied `gx0*tx`/`gx1*sx` `f64x2` paired layout.
   - Vectorized warped octaves 0–1 (`$evalWarpedOctave`) in 2-wide `f64x2` SIMD with cell-pair `i64x2.all_true` cache reuse and L1-hot gradient loads, plus `f64x2` SIMD builder/rim, branchless `v128.bitselect` warp wrap, and combine loops, and `f32x4` SIMD 2-pass thermal talus + crest rounding.
   - Kept all `floor(x)` -> integer conversions via `(i32.wrap_i64 (i64.trunc_f64_s ...))` so `great` ring octave-11 coordinates (`~4.8e11 > 2^31 - 1`) never trap.
3. **Tests (`v2.test.ts`):**
   - Updated linear-memory page assertions from `14/14` to `4/4`.
   - Added `0-ULP` parity coverage for uniform terraced tiles, `small L4` quad-junction blends, multi-cell wrap-seam tiles across `octaveEnd = 0, 1, 2, 8, 12`, a 20-tile `amber-hollow` ring sweep, `dcosBatch(71)` vs `evalBuilderRowTerms` (including non-finite parameters), and invalid-input rejection.

## Verification

- **0-ULP Baseline Parity:** `97/97` bit-exact SHA-256 hash matches (`heights`, `material`, `waterKind`, `waterSurface`, `minH`, `maxH`) against captured `origin/main` baseline for BOTH `generateTile` (WASM) and `generateTileTs` (pure TS), plus `97/97` WASM vs TS parity.
- **WASM Build Check:** `node packages/worldgen/src/terrain/wasm/build.ts --check` PASS (`terrain-v2-kernel.wasm: 4078 bytes <= 4096`).
- **Terrain Node Suite:** `pnpm --filter @arcward/worldgen exec vitest run --project node src/terrain/` — `11/11` files, `66/66` tests passed (`4.80 s`).
- **Stage 1 (`--browser=none`, `0` Chromium, commit `1bdca5b30`):** `pnpm check passed on 1bdca5b30 in 92 s` (`24/24` repo checks in `3.2 s`, `17/17` tasks `0` cached incl. `@arcward/worldgen:test:node` `180+1s/181` / `1019+1s/1020`, `@arcward/sim:test:node` `120+1s/121` / `922+1s/923`, `@arcward/collector:test:node` `88/88` / `633/633`, `@arcward/web:test:node` `474/474` / `2898/2898`, `@arcward/tool-gen-release:test:node` `2/2` / `10/10`, `bundle-budget: passed`); `pnpm --filter @arcward/tool-check test` `31/31` / `232/232`.
- **Stage 2 (full `pnpm check --strict`, commit `a4c0c1c7c` merged with `origin/main@e54738dd5`):** `pnpm check passed on a4c0c1c7c in 96 s` (`24/24` repo checks in `5.1 s`, `17/17` affected tasks `0` cached, `bundle-budget: passed`, full `@arcward/worldgen:test:browser` **`23/23` files / `34/34` tests passed in `3.50 s`**, `0` failures, `0` reruns); `Workers Builds: arcward` **`completed / success`** (check-run `152906760428`).
