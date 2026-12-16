# 2026-12-16 — Vectorize Final 4 `@arcward/worldgen` Life Kernels (Tree-of-Life + Life Pass-2) with Fixed-Width SIMD (`#6810`, `Refs #5376`)

## Summary

Completed **100% fixed-width WASM SIMD coverage across every runtime kernel in `@arcward/worldgen`** by tightening and vectorizing the remaining four scalar kernels in `packages/worldgen/src/life/tree-of-life/wasm/` and `packages/worldgen/src/life/wasm/`:

1. `packages/worldgen/src/life/tree-of-life/wasm/assemblage-kernel.wat` (`686 B -> 835 B <= 4,096 B`):
   - Vectorized `evalAssemblageFits(n)` 2 elements at a time using `i32x4` packing, `f64x2.convert_low_i32x4_u`, `f64x2` jitter multiplication/addition, and `f64x2.gt` + `v128.bitselect` lower-bound clamping (`14` fixed-width SIMD opcodes, `0` Relaxed SIMD, `0` imports, `(memory 1 1)`, `0 memory.grow`).
2. `packages/worldgen/src/life/tree-of-life/wasm/lineage-kernel.wat` (`4,092 B -> 4,092 B <= 4,096 B`):
   - Tightened branch-heavy scalar expressions via `select` and `$lin_ptr`, vectorized `$rotate_hue_jitter` (`evalLineagesPass2`) via `f64x2` (`$clamp2` / `$clamp02_96_2`) and `v128.store` on `[angLo, angHi]` slots (`31` fixed-width SIMD opcodes, `0` Relaxed SIMD, `0` imports, `(memory 1 1)`, `0 memory.grow`).
3. `packages/worldgen/src/life/tree-of-life/wasm/species-kernel.wat` (`3,627 B -> 3,729 B <= 4,096 B`):
   - Added `$clamp2` and `$lerp2` (`f64x2`) and vectorized `$mix_rgb`, both `st` palette tint + `[0.02, 0.96]` clamp pairs (`offset=64`, `offset=88`), and tree scaling pairs (`offset=280`) (`49` fixed-width SIMD opcodes, `0` Relaxed SIMD, `0` imports, `(memory 2 2)`, `0 memory.grow`).
4. `packages/worldgen/src/life/wasm/life-pass2-kernel.wat` (`4,088 B -> 4,080 B <= 4,096 B`):
   - Replaced scalar `$eval_alt_aff` with `$eval_alt_aff2` (`f64x2` + `$ss2` / `$oms2` / `$clamp01_2`), tightened `$max_mat` / `eval_dhds_upper` / `eval_final_accept` / `$radix_pair` / `$u16f`, and vectorized `eval_species_habitat_batch` 2 cells at a time (`100` fixed-width SIMD opcodes, `0` Relaxed SIMD, `0` imports, `(memory 9 9)`, `0 memory.grow`).

Existing bounded `1,000 ms` `.unref?.()` idle disposal (`disposeTreeOfLifeWasmInstances()` and `disposeLifePass2WasmInstance()`, `0 Date.now()`) remains intact and verified under fake timers.

## Kernel Metrics (`wasm-objdump -d` + `build.ts --check`)

| Kernel | Before (B) | After (B) | Cap (B) | Fixed-Width SIMD Ops | Relaxed SIMD | Imports | `memory.grow` | Memory Pages |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `assemblage-kernel.wasm` | 686 | 835 | 4,096 | 14 | 0 | 0 | 0 | `1/1` (`64 KiB`) |
| `lineage-kernel.wasm` | 4,092 | 4,092 | 4,096 | 31 | 0 | 0 | 0 | `1/1` (`64 KiB`) |
| `species-kernel.wasm` | 3,627 | 3,729 | 4,096 | 49 | 0 | 0 | 0 | `2/2` (`128 KiB`) |
| `life-pass2-kernel.wasm` | 4,088 | 4,080 | 4,096 | 100 | 0 | 0 | 0 | `9/9` (`576 KiB`) |

## Paired Timings (Before vs. After on Identical Machine, Node)

Direct kernel micro-benchmarks (`10,000`–`20,000` iterations after `200` warmups, `5,000` iterations for batch kernels):

- `assemblage-kernel` `evalAssemblageFits(128)`: `0.410 us/call -> 0.399 us/call` (`1.03x`)
- `lineage-kernel` `evalLineagesPass2(16)`: `0.152 us/call -> 0.133 us/call` (`1.14x`)
- `lineage-kernel` `evalLineagesPass1(16)`: `0.907 us/call -> 0.950 us/call`
- `species-kernel` `evalSpeciesBatch(64)`: `2.678 us/call -> 2.633 us/call` (`1.02x`)
- `life-pass2-kernel` `eval_species_habitat_batch(2048)`: `32.950 us/call -> 24.550 us/call` (`1.34x`)

Vitest parity & budget suites:

- `tree-of-life/wasm/wasm.test.ts` (`7/7` pass, `0`-ULP parity):
  - `generateTreeOfLife` (`100`-tree batch): `TS=0.1648 ms -> WASM=0.0259 ms` (`6.37x`, budget `2.0 ms`)
  - `provinceAssemblage` (`6` styles): `TS=0.1466 ms -> WASM=0.0320 ms` (`4.58x`)
- `life/wasm/wasm.test.ts` (`5/5` pass, `0`-ULP parity):
  - `evalSpeciesHabitatBatch(4096)`: `TS=0.2339 ms -> WASM=0.0352 ms` (`6.65x`, `24.55 us` raw WASM vs `32.95 us` before)

## Verification

- `node packages/worldgen/src/life/tree-of-life/wasm/build.ts --check`: PASS (`3/3` modules `<= 4,096 B`)
- `node packages/worldgen/src/life/wasm/build.ts --check`: PASS (`life-pass2-kernel.wasm`: `4,080 B <= 4,096 B`)
- `pnpm --filter @arcward/worldgen exec vitest run src/life/tree-of-life/wasm/wasm.test.ts src/life/wasm/wasm.test.ts src/wasm-idle.test.ts src/life/tree-of-life/tree-of-life.test.ts`: PASS (`4/4` files, `27/27` tests)
- Stage-1 off-GPU gate (`0` Chromium): `pnpm check --strict --browser=none` — run and recorded below before opening Draft PR.
