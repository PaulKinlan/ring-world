# perf(render/building): optimize packBuildingBatch TS + f64x2/f32x4 SIMD building-kernel.wat and shrink 16-page (1 MiB) RAM

- Issue: #6737 (Refs #5376)
- Role: `[antigravity worker]`
- Branch: `antigravity/perf-render-building-simd`

## Plan & Three-Way Decision (Design 70)

**Selected Path:** **`WAT_KEEP`** — keep the synchronous zero-import WAT kernel (`3,539 B <= 4,096 B`) because fixed-width SIMD (`f64x2` + `f32x4`, `102` SIMD ops) delivers **1.90x–2.32x** speedup over our 11x-accelerated pure-TS path (`15.5x–25.4x` vs baseline TS) while cutting static linear memory by **`-50.0%` (`16 -> 8` pages, `1,048,576 B -> 524,288 B`, `-512 KiB`)** and disposing to **`0 B` on idle**.

## Summary of Changes

1. **`ALGO_TS_FIRST` (`packages/render/src/building/batch.ts`, `538 <= 600` LOC):**
   - Hoisted local constants (`LOCAL_PART_COUNT`, `LOCAL_INSTANCE_FLOATS`, `LOCAL_PREVIEW_*`, `LOCAL_TILE_BASE_M`, flat `DEFAULT_TINTS_FLAT`), hoisted all batch typed-array references outside hot loops, and removed per-item `_optBPos` aliasing bug (adding dedicated `_deltaPos` fallback scratch after early finite-coordinate guard).
   - Inlined fast `deltaPosS` toroidal wrapping with `safeBuildingDeltaS` overflow fallback and branch-free `clampFinite`.
2. **Fixed-Width `v128` SIMD + 8-Page Aliased Layout (`packages/render/src/building/wasm/building-kernel.wat`, `wasm.ts`, `bytes.ts`, `wasm.test.ts`):**
   - Compiled `.wasm`: **`3,539 B <= 4,096 B`** (`102` fixed-width `v128`/`f64x2`/`f32x4`/`i32x4` SIMD ops via `wasm-objdump`, `0` Relaxed SIMD, `0` imports).
   - Shrunk static `(memory (export "mem") 16 16)` (`1,048,576 B`) to **`(memory (export "mem") 8 8)` (`524,288 B`, `-50.0%`)** by aliasing the `256 KiB` region (`1,024..263,167`) across Pass-1 `ts0/s/u` (`4,096`), startup `MESH_VERTS/INDICES`, and Pass-2 `OUT_INST` (`4,096 * 64 B`), while supporting `4,097..8,192` batches via chunked `cull_chunk` + gathered `pack_visible` without shrinking `BUILDING_WASM_MAX_INPUT` (`8,192`) or `BUILDING_WASM_MAX_VISIBLE` (`4,096`).
   - Vectorized `$cull_reset` (`v128.store` zeroing), `$cull_chunk` (`f64x2` paired `delta_pos_s`, `du`, `dh` via `f64x2.promote_low_f32x4`, `dSq <= maxDistSq`, `i64x2.bitmask` fast skip), and `$pack_visible` (`f32x4` clamped `scaleMeta` and tone-jittered PBR `tintSheltered` stored via `v128.store`).
   - Added `BUILDING_WASM_MEMORY_PAGES = 8`, `getBuildingWasmMemoryBytesForTest()` (`524,288 B -> 0 B` idle disposal verified via `disposeBuildingWasmInstance()`), and `6,144`-item chunked-vs-TS parity test in `packages/render/src/building/wasm.test.ts`.
   - Added `packages/render/src/building/wasm/pack.bench.ts` for repeatable TS-vs-WASM `vitest bench` comparisons across `128 / 1,024 / 4,096 / 8,192`.

## Stage 1 Measurements & Verification (`0` Chromium)

- **`vitest bench` (`src/building/wasm/pack.bench.ts`, `great`/`debugRing`):**

| Batch | Visible | Baseline TS | Opt TS (`batch.ts`) | Baseline WASM | SIMD WASM (`building-kernel.wasm`) | WASM vs Opt TS | WASM vs Base TS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `n=128 (all-vis)` | 128 | 29.5 us | 2.6 us (**11.35x**) | 2.3 us | **1.9 us** | **1.37x** | **15.53x** |
| `n=1024 (all-vis)` | 1024 | 231.5 us | 19.2 us (**12.06x**) | 12.4 us | **9.6 us** | **2.00x** | **24.11x** |
| `n=4096 (all-vis)` | 4096 | 935.4 us | 85.5 us (**10.94x**) | 46.7 us | **36.8 us** | **2.32x** | **25.42x** |
| `n=8192 (half-culled)` | 4096 | 1,114.7 us | 130.5 us (**8.54x**) | 60.4 us | **68.6 us** (chunked) | **1.90x** | **16.25x** |

- **Existing Budget Benchmarks (`measureBudget`):**
  - `building.test.ts` (`pack 1,024`): `normalised = 0.0765 ms -> 0.0334 ms` (`2.29x` faster)
  - `wasm.test.ts` (`pack 2,048`): `raw = 0.0229 ms -> 0.0176 ms` (`1.30x` faster)
- **Stage 1 Checks (`0` Chromium):**
  - `node packages/render/src/building/wasm/build.ts --check`: `building-kernel.wasm: 3539 bytes (<= 4096)`
  - `pnpm --filter @arcward/render exec biome check src/building`: clean (`13` files)
  - `pnpm --filter @arcward/render exec vitest run --project node src/building/building.test.ts src/building/wasm.test.ts`: `2/2` files, `22/22` tests pass
  - Stage 1 full off-GPU gate (`env -u CI pnpm check --strict --browser=none`): `pnpm check passed on a8b8b9cc0 in 70 s` (`repo checks: 5.2 s`, `Tasks: 7/7`, `@arcward/web:test:node` `477/477` / `2,912/2,912`, `bundle-budget: passed`, `0` Chromium).

## Stage 2 Measurements & Verification (GPU / Browser & Visual Refs)

- Merged `origin/main@9c7e0f2e1` cleanly (`MAIN_AHEAD_BY=0`) and verified exact `b120c14b8`:
- `env -u CI pnpm check --strict` on `b120c14b8`: `pnpm check passed on b120c14b8 in 82 s` (`@arcward/render:test:browser`: `180 passed | 1 skipped (181)` files / `564 passed | 1 skipped (565)` tests in `48.01 s` under `apple · metal-3`, `browser tests (full: @arcward/render): passed in 49.2 s`).
- `env -u CI pnpm --filter @arcward/tool-bench test:browser` on `b120c14b8`: `17/17` tests pass in `22.23 s` (`ref-first-light: 0.02%`, `ref-from-the-ridge: 1.24%`, `ref-high-day: 0.55%`, `ref-into-the-ground: 0.07%`, `ref-into-the-star: 0.17%`, `ref-long-dusk: 0.04%`, `ref-under-the-plate: 0.24%`).
- `Workers Builds: arcward`: `completed/success` (`id=153036946281`) on `b120c14b8`.
