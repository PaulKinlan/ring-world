# Session Log — 2026-12-16 (`atmos-water-wasm-simd`, Issue #6759)

- **Role:** `[antigravity worker]`
- **Branch:** `antigravity/atmos-water-wasm-simd-4b5d`
- **Issue:** `#6759` (`Refs #5376`, `#5374`, `#1930`, `#736`)
- **Owned files:**
  - `packages/render/src/atmosphere/wasm/lut-kernel.wat`
  - `packages/render/src/atmosphere/wasm/lut-kernel.wasm`
  - `packages/render/src/atmosphere/wasm/bytes.ts`
  - `packages/render/src/atmosphere/wasm/lut.test.ts`
  - `packages/render/src/water/wasm/tiles-kernel.wat`
  - `packages/render/src/water/wasm/tiles-kernel.wasm`
  - `packages/render/src/water/wasm/bytes.ts`
  - `packages/render/src/water/wasm.test.ts`
  - `docs/log/2026-12-16-atmos-water-wasm-simd.md`

## Summary of Changes

1. **`packages/render/src/atmosphere/wasm/lut-kernel.wat` Fixed-Width WASM SIMD (`1,573 B -> 1,650 B <= 4,096 B`):**
   - Replaced scalar `y`-row math and 12 per-channel scalar `f32.store` / `i64.store` writes with paired-row `f64x2` sun-angle/phase evaluation (`$vVec`, `$sunCosVec`, `$posCosVec`, `$posCos3Vec`, `$phaseVec`, `$lsVec`, `$wAmtVec`), `f64x2` RG channel vectors (`$baseStarRG`, `$dayRG`, `$warmSkyRG`, `$warmRG`), and `v128.store` `f32x4` texel writes (`$transVec`, `f32x4.demote_f64x2_zero` + `f32x4.replace_lane`) for both zero-optical-depth and scattering branches.
   - Rebuilt `lut-kernel.wasm` and `bytes.ts` via `build.ts` (`--check` verified).
2. **`packages/render/src/water/wasm/tiles-kernel.wat` Fixed-Width WASM SIMD (`2,578 B -> 2,944 B <= 4,096 B`):**
   - Added `$ripple_hash4` (`i32x4`) hashing all 4 grid corners in parallel, sharing `(ix0, ix1)` across 4 consecutive horizontal pixels in `bake_water_ripples` Mip 0, evaluating all 4 pixels in `f32x4` (all ripple constants are exact dyadic floats matching TS reference `<= 1 LSB` across all 9 mip levels), and packing/writing 4 RGBA8 texels per `v128.store` via `i32x4.shl` + `v128.or`.
   - Vectorized Mips 1..8 2×2 box downsample using `v128.load` + `i8x16.shuffle` + `i16x8.extend_{low,high}_i8x16_u` + `i16x8.shr_u(..., 2)` + `i8x16.narrow_i16x8_u`.
   - Vectorized `pack_water_tile` `kindCounts[0..7]` zeroing, `$flow_mps2` (`f64x2`), dry-bank neighbor flow accumulation (`f64x2`), and `sbBase` `v128.store` (`f32x4`) writes.
   - Rebuilt `tiles-kernel.wasm` and `bytes.ts` via `build.ts` (`--check` verified).
3. **SIMD Opcode & Memory-Bound Assertions (`lut.test.ts`, `water/wasm.test.ts`):**
   - Added fixed-width SIMD opcode (`> 0`), zero-Relaxed-SIMD (`=== 0`), and zero-`memory.grow` assertions inspecting both comment-stripped `.wat` sources and `wasm-objdump -d` disassembly on committed `.wasm` binaries.

## WASM Binary & Opcode Audit (`wasm-objdump -d / -x`)

| Kernel | Baseline Bytes | SIMD Bytes | SIMD Opcodes | Relaxed SIMD | Imports | `memory.grow` | Static Memory |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `atmosphere/wasm/lut-kernel.wasm` | 1,573 B | 1,650 B | 93 | 0 | 0 | 0 | 12/12 pages (768 KiB) |
| `water/wasm/tiles-kernel.wasm` | 2,578 B | 2,944 B | 165 | 0 | 0 | 0 | 8/8 pages (512 KiB) |

## Benchmarks

Measured before and after edits in isolated Node/Vite SSR runs using `@arcward/perfkit` `measureBudget` (`rounds: 10/15/5`, `warmups: 3/3/2`) plus steady-state loops (`50` / `200` / `20` iterations):

| Benchmark | Baseline WASM (`measureBudget` / steady) | SIMD WASM (`measureBudget` / steady) | Pure TS | Speedup vs Baseline WASM | Speedup vs Pure TS |
| --- | --- | --- | --- | ---: | ---: |
| `buildAtmosLutsCpu` (`tuned`, 256×64×3) | 0.2470 ms (`norm=0.2429 ms`) / 0.3358 ms | 0.1874 ms (`norm=0.1874 ms`) / 0.1930 ms | 1.7469 ms | ~1.32x (`~1.74x` steady) | ~9.32x |
| `packWaterTileData` (`river-bend` L0, 65×65) | 0.0417 ms (`norm=0.0417 ms`) / 0.0412 ms | 0.0364 ms (`norm=0.0364 ms`) / 0.0368 ms | 0.7241 ms | ~1.15x (`~1.12x` steady) | ~19.89x |
| `bakeWaterRippleMipsWithWasm` (256×256 + 9 mips) | 0.5408 ms (`norm=0.5408 ms`) / 0.5529 ms | 0.1563 ms (`norm=0.1563 ms`) / 0.1599 ms | — | ~3.46x (`~3.46x` steady) | — |

Also observed in `vitest run --project node src/water/wasm.test.ts`:
- `[water-tiles-wasm] pack=0.0241 ms, ripple=0.1774 ms (factor=1.75)`

## Checks

- **Stage 1 (off-GPU):**
  - `node --experimental-strip-types packages/render/src/atmosphere/wasm/build.ts --check` (`1,650 B <= 4,096 B`) — passed.
  - `node --experimental-strip-types packages/render/src/water/wasm/build.ts --check` (`2,944 B <= 4,096 B`) — passed.
  - `vitest run --project node src/atmosphere/wasm/lut.test.ts src/water/wasm.test.ts src/wasm-idle.test.ts` — passed.
  - `pnpm exec biome check` on edited files — passed.
- **Stage 2 (Chromium + real GPU):**
  - `env -u CI pnpm --filter @arcward/tool-bench test:browser`: `17/17` passed in `22.85 s` (`apple · metal-3`):
    - `ref-first-light`: `0.02%` changed (`14/57600 px`, `mean Δ=0.18`)
    - `ref-from-the-ridge`: `1.24%` changed (`717/57600 px`, `mean Δ=0.67`)
    - `ref-high-day`: `0.80%` changed (`460/57600 px`, `mean Δ=2.95`) — note an initial run had an intermittent `15.19%` cloud-settle variance that also reproduced on unmodified `origin/main@3ee01b5b7` at `15.70%` (filed as `#6774`).
    - `ref-into-the-ground`: `1.10%` changed (`631/57600 px`, `mean Δ=3.95`)
    - `ref-into-the-star`: `0.17%` changed (`100/57600 px`, `mean Δ=0.26`)
    - `ref-long-dusk`: `0.04%` changed (`23/57600 px`, `mean Δ=0.18`)
    - `ref-under-the-plate`: `0.14%` changed (`79/57600 px`, `mean Δ=0.62`)
  - Full `pnpm check` run on exact PR head recorded in PR comment.
