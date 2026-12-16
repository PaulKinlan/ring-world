# 2026-12-16 — Perf: Fixed-Width SIMD for `shapes-kernel.wat` and `frond-kernel.wat` (`#6777`, `Refs #5376, #5374`)

## Goal
Vectorize cold-boot procedural tree & foliage mesh kernels `packages/worldgen/src/life/shapes/wasm/shapes-kernel.wat` (`4,002 B`, `4/4` pages = `256 KiB`) and `frond-kernel.wat` (`3,131 B`, `4/4` pages = `256 KiB`) with fixed-width WASM SIMD (`f64x2` / `f32x4` / `i32x4` / `v128.store`, `0` Relaxed SIMD opcodes, `<= 4,096 B` each, `0` imports, `0 memory.grow`), preserving exact `0-ULP` bit-exact parity and recording before/after timings.

## Baseline (`origin/main@73b9e89aa`)
- `shapes-kernel.wasm`: `4,002 B <= 4,096 B`, `0` SIMD ops, `0` imports, `4/4` pages.
- `frond-kernel.wasm`: `3,131 B <= 4,096 B`, `0` SIMD ops, `0` imports, `4/4` pages.
- Baseline `shapes/wasm/wasm.test.ts`: `6/6` PASS (`life-shapes growTree (32 trees): TS=0.4433ms/tree | WASM=0.2768ms/tree (1.60x) | kernel(40tubes+300cards): TS=0.4811ms | WASM=0.1809ms (2.66x)`).

## Changes (`antigravity/shapes-wasm-simd-1`)
1. `packages/worldgen/src/life/shapes/wasm/shapes-kernel.wat`:
   - Vectorized `$norm3` (`f64x2` squared norm + normalized `[x*inv, y*inv]` `v128.store`), `$write_vert` (`f32x4.demote_f64x2_zero` + `i64.store`), `$clamp_hv` (`f64x2` `[x, z]` radial clamping + `[x, y]` `v128.store`, keeping exact `<minY`/`>maxY` `-0.0` branch), `$ring_pt` (`f64x2`), `$acc3` (`f64x2.add`), and `$emit_hull` (`v128.store` zeroing + `f64x2` triangle edges and cross product `[fx, fy]`).
   - Vectorized `emitTube` (`f64x2` ring basis `[uxy, vxy]` radial/normal/position transforms) and `emitFoliageChunk` (card `f64x2` radius/flat transform, `v128.store` paired sway stores, and factored `f64x2` `$emit_needle_dir`).
2. `packages/worldgen/src/life/shapes/wasm/frond-kernel.wat`:
   - Vectorized `$norm3`, `$write_vert`, `$clamp_hv`, `$ring_pt`, `$acc3`, and `$emit_hull` with identical fixed-width `v128`/`f64x2`/`f32x4` instructions, plus `f64x2` `[s1, s2]` sway clamping & `v128.store` paired sway writes in `emitFrondChunk`.
3. `packages/worldgen/src/life/shapes/wasm/wasm.test.ts` & regenerated `.wasm` / `bytes.ts`:
   - Added explicit fixed-width SIMD verification (`0xfd` WASM SIMD bytecode + `v128`/`f64x2`/`f32x4`/`i32x4`/`i64x2`/`i8x16` WAT opcodes, `0` Relaxed SIMD), `0` imports, bounded memory (`mem.grow(1)` throws `RangeError`), and `disposeShapesWasmInstances()` `0-ULP` parity checks across both modules.

## Results (After)

### Binary & SIMD Audit (`2/2 = 100%` SIMD, `0` Relaxed)
| Module | Size (B) | Limit | Fixed-Width SIMD Ops (`wasm-objdump -d`) | Relaxed Ops | Imports | Memory Pages |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `shapes-kernel.wasm` | 4,093 | <= 4,096 | 137 | 0 | 0 | 4 / 4 |
| `frond-kernel.wasm` | 3,195 | <= 4,096 | 95 | 0 | 0 | 4 / 4 |

### Timings (5-round median isolated kernels + 32-tree species bake)
- Isolated `shapes.emitTube(16x8, close)`: `0.87 us` -> `0.77 us` (**`-11.7%`**)
- Isolated `shapes.emitFoliageChunk(card, 128)`: `17.07 us` -> `15.59 us` (**`-8.7%`**)
- Isolated `shapes.emitFoliageChunk(needle, 128)`: `38.87 us` -> `39.14 us` (`+0.7%`, within single-run noise)
- Isolated `frond.emitFrondChunk(full, 128)`: `28.58 us` -> `27.59 us` (**`-3.5%`**)
- Isolated `frond.emitFrondChunk(simp, 128)`: `18.22 us` -> `17.53 us` (**`-3.8%`**)
- Full `growTree` across all 32 species/variant meshes (`wasm.test.ts`): `0.2768 ms/tree` -> `0.2608 ms/tree` (**`1.64x` vs TS**, `0-ULP` parity across `src/life/shapes/` `4/4` files / `24/24` Node tests).
