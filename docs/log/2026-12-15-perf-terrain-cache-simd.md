# Session log — Terrain cache TS + fixed-width WASM SIMD (#6714, Refs #5376)

- **Date:** 2026-12-15
- **Branch:** `antigravity/perf-terrain-cache-simd`
- **Issue:** Closes #6714 (Refs #5376, #1910)
- **Author:** `[antigravity worker]`
- **Design ref:** Design 70 (`docs/design/70-perf-benchmarking-and-budgets.md`)

## Goal

Optimize pure-TS `bakeTerrainLayer` (`ALGO_TS_FIRST`, staying within `god-files-allowlist.json` `1814` LOC budget for `packages/render/src/terrain/cache.ts`) and vectorize `packages/render/src/terrain/cache-wasm/cache-kernel.wat` using WebAssembly fixed-width 128-bit SIMD (`v128`, zero Relaxed SIMD, zero imports, `<= 4,096 B`, static `5` pages `327,680 B`).

## Changes

1. **Pure-TS optimization (`packages/render/src/terrain/cache.ts`, `1788` LOC `< 1814` allowlist):**
   - Added `clampHalfInline` and hoisted the `!base && f16` fast path inside `updateSlopesFromHeights`.
   - Added aligned `Uint32Array` 4-texel fast scan for uniform/water material detection and `!hasWater` fast loop in `bakeTerrainLayer` pack pass.
   - Extracted `accFilledNeighbor` to remove 8-way duplication in `tryFillCoastalTexel` while preserving summation order and edge parity.

2. **Fixed-width 128-bit WASM SIMD vectorization (`packages/render/src/terrain/cache-wasm/cache-kernel.wat`, `cache-kernel.wasm`, `bytes.ts`):**
   - `$scan`: `i8x16` SIMD (`i8x16.eq` + `i8x16.bitmask` + `i32.ctz` + `i8x16.ne`) with overlapping tail read over `IN_MAT`.
   - `$ch`: `f32x4.max` vectorized water-level height clamp with overlapping tail quad over `OUT_HEIGHTS`.
   - `$f32x4ToF16` + `$subHalf`: vectorized `f32x4` IEEE-754 `rg16float` clamping and rounding (`[-65504, 65504]`, `NaN -> 0`, normal `0x38800000` single-shift carry, scalar `$subHalf` fallback only when any lane is non-zero subnormal), plus 4-byte `m4` bitmasking and overlapping `ix = 60 -> 61` row tail (eliminating scalar `$clampAndHalf` and `$writeSlope`).
   - `$blendAxis`: inline `f32x4` `0.25 * (L + R) + 0.5 * C` SIMD blur with horizontal sliding-window registers (`$xlh`) when `!hasWater && ptrStep == 16`, plus `v128` copies in `$blendMixedDry` and `$fillCorner`.
   - `$accPair` / `$tryFillCoastalTexel` / `$fillEdge`: local `v128` (`f32x4`) dilation averaging (removing 5 mutable `f64`/`i32` globals and `$acc*` helper calls).
   - `$pack`: `f32x4` finite/`NaN`/`<= 0`/`+Inf` mask, `f32x4.sqrt` + `i32x4.trunc_sat_f32x4_s` sRGB LUT indexing, and `f64` alpha rounding parity.

3. **Tests (`packages/render/src/terrain/cache-wasm.test.ts`):**
   - Added unit coverage for fixed-width SIMD presence / zero Relaxed SIMD and exact parity on subnormal slopes (`< 2^-14`) and tail-overlap edges (`4488`, `4224`).

## Design 70 Accounting & Benchmark Results (Pure-Node Vite SSR, macOS)

| Metric | Baseline (`origin/main`) | After SIMD + TS | Notes |
| --- | --- | --- | --- |
| `cache-kernel.wasm` bytes | `4,059 B` | `4,051 B` | `<= 4,096 B` (`wat2wasm 1.0.42`, `-8 B`) |
| SIMD / Relaxed SIMD ops | `0` / `0` | `138` WAT (`129` `0xfd`) / `0` | Fixed-width `v128` only |
| Linear memory bounds | `5..5` pages (`327,680 B`) | `5..5` pages (`327,680 B`) | `0` imports, `memory.grow` throws `RangeError` |
| Cold WASM init (Node) | `0.580 ms` | `1.137 ms` | Single-run variance `< 1.5 ms` |
| `ocean` (TS / WASM) | `5.17 us` / `4.45 us` | `2.90 us` / `2.94 us` | TS `1.78x`, WASM `1.51x` faster |
| `dry` (TS / WASM) | `75.71 us` / `30.84 us` | `70.03 us` / `9.23 us` | WASM **`3.34x` faster** (`7.59x` vs TS) |
| `mixed_dry` (TS / WASM) | `170.05 us` / `127.02 us` | `203.49 us` / `49.12 us` | WASM **`2.59x` faster** (`4.14x` vs TS) |
| `coastal` (TS / WASM) | `243.59 us` / `91.61 us` | `311.63 us` / `57.94 us` | WASM **`1.58x` faster** (`5.38x` vs TS) |
| `steep_ridge` (TS / WASM) | `170.58 us` / `129.90 us` | `209.39 us` / `48.85 us` | WASM **`2.66x` faster** (`4.29x` vs TS) |
| `random` (TS / WASM) | `372.76 us` / `196.16 us` | `370.58 us` / `86.52 us` | WASM **`2.27x` faster** (`4.28x` vs TS) |
| `cache.test.ts` coastal best | `0.105 ms` | `0.068 ms` | `1.54x` faster (`budget 1.0 ms`) |

## Verification

- `node packages/render/src/terrain/cache-wasm/build.ts --check`: passed (`cache-kernel.wasm: 4051 bytes (<= 4096)`).
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/cache-wasm.test.ts src/terrain/cache.test.ts`: passed (`25/25`, zero failures).
- `pnpm --filter @arcward/tool-check exec vitest run src/wasm-simd-fallback.test.ts`: passed (`2/2`, zero failures).
- Stage-1 off-GPU check on `4df6cc747` (`TURBO_FORCE=true pnpm check --strict --browser=none`, `0` Chromium): passed in `40 s` (`repo checks: 4.3 s` / 24/24, `Tasks: 7/7`, `bundle-budget: passed`).
- Stage-2 full Chromium/WebGPU check on `0bf4a57de` (`env -u CI pnpm check --strict`, uncached, `0` behind `origin/main@080f0467d`): `pnpm check passed on 0bf4a57de in 89 s` (`repo checks: 4.4 s`, `@arcward/render:test:browser` `183 passed | 1 skipped (184)` files / `570 passed | 1 skipped (571)` tests in `48.82 s`, `0` failures, `0` reruns).
- Stage-2 visual metal-3 refs on `0bf4a57de` (`env -u CI pnpm --filter @arcward/tool-bench test:browser`): `17/17` passed in `22.42 s` (`ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.97%`, `ref-into-the-ground` `0.52%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.14%`).
