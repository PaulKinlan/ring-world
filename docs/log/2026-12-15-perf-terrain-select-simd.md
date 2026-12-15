# perf(render/terrain): vectorize CDLOD select-kernel.wat with fixed-width SIMD and shrink 11-page RAM footprint

- Issue: #6725 (Refs #5376)
- Role: `[antigravity worker]`
- Branch: `antigravity/perf-terrain-select-simd`

## Plan & Three-Way Decision (Design 70)

**Selected Path:** **`WAT_KEEP`** — keep the synchronous zero-import WAT kernel (`4,081 B <= 4,096 B`) because the fast fixed-width `f64x2` SIMD WASM path still delivers **1.94x–2.13x** speedup over optimized pure TS (`1.06x` even on heavy JS-callback bounds frames, and `1.73x` in `encode-and-cull.bench.ts`) while shrinking permanent linear memory RAM by **`-72.7%` (`11 -> 3` pages, `704 KiB -> 192 KiB`, `-512 KiB`)**.

## Summary of Changes

1. **`ALGO_TS_FIRST` (`packages/render/src/terrain/select.ts`, `919 <= 922` LOC allowlist):**
   - Hoisted local numeric/array constants (`LOCAL_TILE_BASE_M`, `LOCAL_MAX_TILE_LEVEL`, `LOCAL_MIN_LOD_MULTIPLIER`, `WASM_TILE_STRIDE`, `LEVEL_EDGE_M`, `LEVEL_HALF_SCALE0`) outside module-getter traps.
   - Switched frustum `planes` (`Float64Array(32)`) from AoS `[p*4+0..3]` to SoA (`nx[0..7]`, `ny[0..7]`, `nz[0..7]`, `d[0..7]`) across `buildFrustumPlanes`, `tileIntersectsFrustum`, and the WASM kernel.
   - Skipped vertical `sin(0.5 * theta)`, `z0`/`z1`, `minZ`/`maxZ`, and `nz * pz` work whenever `startPlane >= 5` (wedge planes `5..7` have `nz === 0`).
   - Inlined `deltaAlong` fast path (with `Number.isFinite` fallback) and `Math.hypot` -> `Math.sqrt(cs*cs + cu*cu + dzSq)` in `selectTilesIntoTs`, plus direct `tiles[i] ?? ensureSelectedSlot(...)` slot reuse.
2. **Fixed-Width `v128` SIMD + 3-Page Memory (`packages/render/src/terrain/wasm/select-kernel.wat`, `wasm.ts`, `bytes.ts`, `wasm.test.ts`):**
   - Compiled `.wasm`: **`4,081 B <= 4,096 B`** (`49` fixed-width `v128`/`f64x2` SIMD ops via `wasm-objdump`, `0` Relaxed SIMD, `0` imports).
   - Shrunk linear memory `(memory (export "memory") 11 11)` (`720,896 B`) to **`(memory (export "memory") 3 3)` (`196,608 B`, `-72.7%` / `-524,288 B`)**:
     - `bc` bounds cache resized cleanly `2048 -> 1024` entries (`0x1000..0xA7FF`, `38 KiB`).
     - `outTiles` packed at `0xB000..0x2EFFF` (`MAX_TILES = 2048`, `144 KiB`), falling back cleanly (`status = 2`) to `selectTilesIntoTs` when selection exceeds `2048` tiles.
   - Vectorized `$tile_intersects_frustum` in `f64x2`: parallel `[rMin, rMax]` / `[zMin, zMax]` curve sample bounds (`f64x2.mul`/`add`/`min`/`max`), skipped `sin(0.5*theta)` + `zVec` when `hasBounds === 0`, and unified `f64x2` 2-planes-at-a-time SoA frustum dot-product culling (`v128.bitselect`, `f64x2.ge`, `f64x2.lt`, `v128.any_true`).
   - Added fixed `3`-page (`grow(1)` throws `RangeError`) and `> 2048` overflow fallback parity (`2,513` tiles) tests to `packages/render/src/terrain/wasm.test.ts`.

## Stage 1 Measurements & Verification (`0` Chromium)

- **Multi-Scenario Node Comparison (`N=400` after `60` warmups, `greatRing`):**

| Scenario | Tiles | Baseline TS | Opt TS (`select.ts`) | Baseline WASM | SIMD WASM (`select-kernel.wasm`) | WASM vs Opt TS | WASM vs Base TS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `1440p_cap256` | 253 | 0.3505 ms | 0.2434 ms | 0.1522 ms | **0.1144 ms** | **2.13x** | **3.06x** |
| `1440p_cap512` | 267 | 0.0436 ms | 0.0311 ms | 0.0205 ms | **0.0148 ms** | **2.11x** | **2.95x** |
| `high_alt_4500m` | 239 | — | 0.0250 ms | — | **0.0129 ms** | **1.94x** | — |
| `cb_bounds_cap256` | 243 | 0.0420 ms | 0.0323 ms | 0.0290 ms | **0.0305 ms** | **1.06x** | **1.38x** |
| `uncapped_1440p` | 267 | 0.0426 ms | 0.0281 ms | 0.0195 ms | **0.0142 ms** | **1.97x** | **3.00x** |

- **`encode-and-cull.bench.ts -t terrain/select` (`vitest bench`):**
  - Baseline: `ts = 0.1095 ms`, `wasm = 0.0237 ms` (`4.61x`, with module-getter warnings)
  - After: **`ts = 0.0225 ms` (`4.87x` TS speedup)**, **`wasm = 0.0130 ms` (`1.82x` WASM speedup, `8.42x` vs baseline TS, `1.73x` vs opt TS)**, zero getter warnings.
- **Stage 1 Checks:**
  - `node packages/render/src/terrain/wasm/build.ts --check`: `select-kernel.wasm: 4081 bytes (<= 4096)`
  - `pnpm --filter @arcward/render exec biome check src/terrain`: `60` files clean
  - `pnpm --filter @arcward/render exec vitest run --project node src/terrain/select.test.ts src/terrain/wasm.test.ts src/terrain/curvature-cdlod.test.ts`: `3/3` files, `24/24` tests pass (`norm=0.1089ms` vs `0.1446ms` baseline)
  - `pnpm --filter @arcward/tool-check test`: `31/31` files, `233/233` tests pass (incl. `wasm-bounds`, `wasm-simd-fallback`, `god-files`)
  - Stage 1 full off-GPU gate (`env -u CI pnpm check --strict --browser=none`): `pnpm check passed on 25cdbfeb0 in 41 s` (`repo checks: 4.3 s`, `Tasks: 7/7`, `@arcward/web:test:node` `476/476` / `2,909/2,909`, `bundle-budget: passed`, `0` Chromium).

## Stage 2 Measurements & Verification (GPU / Browser & Visual Refs)

- Merged `origin/main@b971d1c51` cleanly into `antigravity/perf-terrain-select-simd` (`2cd3423cc`, `MAIN_AHEAD_BY=0`).
- `env -u CI pnpm check --strict` on `2cd3423cc`: `pnpm check passed on 2cd3423cc in 95 s` (`@arcward/render:test:browser`: `180 passed | 1 skipped (181)` files / `564 passed | 1 skipped (565)` tests in `48.08 s` under `apple · metal-3`, `browser tests (full: @arcward/render): passed in 49.3 s`).
- `env -u CI pnpm --filter @arcward/tool-bench test:browser` on `2cd3423cc`: `17/17` tests pass in `24.31 s` (`ref-first-light: 0.02%`, `ref-from-the-ridge: 1.24%`, `ref-high-day: 0.54%`, `ref-into-the-ground: 1.11%`, `ref-into-the-star: 0.17%`, `ref-long-dusk: 0.04%`, `ref-under-the-plate: 0.24%`).
- `Workers Builds: arcward`: `completed/success` (`id=153022324753`) on `2cd3423cc`.
