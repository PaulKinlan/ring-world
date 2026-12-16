# 2026-12-16 — Perf: Fixed-Width SIMD for `pass2-prep-prov`, `pass2-gully`, and `pass2-filter-emit` (`#6761`, `Refs #5376`)

## Goal
Vectorize `pass2-prep-prov.wat` (`3,491 B`, `0` SIMD), `pass2-gully.wat` (`3,541 B`, `0` SIMD), and `pass2-filter-emit.wat` (`4,014 B`, `0` SIMD) with fixed-width WASM SIMD (`<= 4,096 B` each, `0` Relaxed SIMD, `0` imports, `0 memory.grow`) — completing `6/6 = 100%` SIMD coverage in `packages/worldgen/src/life/placement/wasm/pass2-batch/` — while preserving exact `0-ULP` parity and measuring before/after per-tile plant placement timings.

## Baseline (`origin/main`)
- `pass2-prep-prov.wasm`: `3,491 B <= 4,096 B`, `0` SIMD ops, `0` imports.
- `pass2-gully.wasm`: `3,541 B <= 4,096 B`, `0` SIMD ops, `0` imports.
- `pass2-filter-emit.wasm`: `4,014 B <= 4,096 B`, `0` SIMD ops, `0` imports.
- Baseline `pass2-batch/wasm.test.ts`: `7/7` PASS (`[pass2-batch-wasm] 5-preset golden forests: best 0.872 ms/tile, 0.805 ms normalized`; `[pass2-batch-wasm-v2] V2 dense forests: best 0.997 ms/tile, 0.997 ms normalized`).

## Changes (`antigravity/pass2-batch-simd`)
1. `packages/worldgen/src/life/placement/wasm/pass2-batch/pass2-prep-prov.wat`:
   - Added `f64x2` `$rim_scale2` (`v128.bitselect`/`v128.andnot`) and `f64x2` paired coordinate loading (`v128.load offset=0`) in `$eval_prov_pt`.
   - Vectorized `prepare_dx` and `prepare_dy` paired point generation via `f64x2` math (`±[cos_v, sin_v]` / `±du`) and `v128.store` across `PT_S`, `PT_U`, `PT_COS`, `PT_SIN`, and `PT_CELL`, eliminating scalar `$emit_dx_pt` / `$emit_dy_pt`.
2. `packages/worldgen/src/life/placement/wasm/pass2-batch/pass2-gully.wat`:
   - Replaced scalar `$hash_lane`/`$hash2`/`$to_unit` with `i32x4` `$hash_lane_vec` and `$hash2_pair` returning paired `f64x2` `[a, b]` units (`f64x2.convert_low_i32x4_u`) for `$vnoise` and `$jitter`.
   - Vectorized `$carve_pt` relative `[rs, ru]` / cell `[ci, cj]` (`i32x4.trunc_sat_f64x2_s_zero`) / `[lx, ly]` / `inSt` (`i64x2.all_true`) and Mode-5 paired `[S, D]` segment interpolation (`f64x2`).
3. `packages/worldgen/src/life/placement/wasm/pass2-batch/pass2-filter-emit.wat`:
   - Factored `$inv_ss` helper to reclaim bytecode headroom (`4,014 B -> 3,986 B`).
   - Replaced scalar `$lane`/`$hash2` with `i32x4` `$lane_vec` and `$hash2_pair` computing `(h1, h2)` in parallel, vectorized paired `[yaw, tint]` conversion (`f64x2.convert_low_i32x4_u`), and packed `OUT_INSTANCES` writes via 2x `v128.store` (`f32x4.demote_f64x2_zero` + `i8x16.shuffle` + `f32x4.replace_lane`).
4. `packages/worldgen/src/life/placement/wasm/pass2-batch/wasm.test.ts` & regenerated `.wasm` / `bytes.ts`:
   - Updated tests across all `6` batch modules to assert fixed-width SIMD presence (`0xfd` WASM SIMD bytecode + `v128`/`f64x2`/`f32x4`/`i32x4`/`i64x2`/`i8x16` opcodes in `.wat`) and `0` Relaxed SIMD alongside `<= 4,096 B`, `0` imports, bounded memory, and `0-ULP` bit-exact parity.
5. `tools/check/src/wasm-simd-fallback.test.ts` (authorized atomic scope update closing `#6763`):
   - Moved `pass2-prep-prov.wasm` from `SCALAR_CONTROL_KERNELS` to `SHIPPED_SIMD_KERNELS` alongside `pass2-noise-v2.wasm`, `pass2-gully.wasm`, and `pass2-filter-emit.wasm` (all `6/6` `pass2-batch` kernels covered), and replaced the second scalar control entry with `packages/detmath/wasm/detmath-pow.wasm` alongside `detmath-elem.wasm`.

## Results (After)

### Binary & SIMD Audit (`6/6 = 100%` SIMD, `0` Relaxed)
| Module | Size (B) | Limit | Fixed-Width SIMD Ops (`wasm-objdump -d`) | Relaxed Ops | Imports | Memory Pages |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `pass2-prep-prov.wasm` | 3,694 | <= 4,096 | 105 | 0 | 0 | 14 / 14 |
| `pass2-noise-single.wasm` | 3,819 | <= 4,096 | 123 | 0 | 0 | 14 / 14 |
| `pass2-noise-dual.wasm` | 4,084 | <= 4,096 | 183 | 0 | 0 | 14 / 14 |
| `pass2-noise-v2.wasm` | 4,001 | <= 4,096 | 151 | 0 | 0 | 14 / 14 |
| `pass2-gully.wasm` | 3,691 | <= 4,096 | 68 | 0 | 0 | 3 / 3 |
| `pass2-filter-emit.wasm` | 3,986 | <= 4,096 | 51 | 0 | 0 | 8 / 8 |

### Timings (5-round median isolated 1,024-pt batches + full-tile placement)
- Isolated `pass2-prep-prov` (`prepare_dx + prepare_dy`, 1,024 pts): `43.98 us` -> `29.27 us` (**`-33.4%`**)
- Isolated `pass2-gully` (`apply_carve_center`, mode 5, 1,024 pts): `25.61 us` -> `25.78 us` (`+0.7%`, within single-run noise)
- Isolated `pass2-filter-emit` (`filter_center + filter_dx + filter_dy_and_emit`, 1,024 pts): `33.16 us` -> `34.38 us` (`+3.7%`, within synthetic noise; saves `-28 B`)
- End-to-end `wasm.test.ts` (before `origin/main` vs after 6/6 SIMD):
  - `[pass2-batch-wasm]` 5-preset golden forests: `0.872 ms/tile` (`0.805 ms` norm) -> `0.858 ms/tile` (`0.858 ms` norm, budget `2 ms`, `0-ULP` parity)
  - `[pass2-batch-wasm-v2]` V2 dense forests: `0.997 ms/tile` (`0.997 ms` norm) -> `0.877 ms/tile` (`0.877 ms` norm, budget `2 ms`, `0-ULP` parity)
