# 2026-12-15 — Vectorize `overview-kernel.wat` row loop with `f64x2` `v128` SIMD (`Closes #6394`)

- **Branch:** `antigravity/perf-6394-overview-kernel-v128` (base: `origin/main` `1d159ce01`)
- **Author:** `[antigravity render-post]`
- **Files owned:** `packages/worldgen/src/overview/wasm/**`, `docs/log/2026-12-15-perf-6394-overview-kernel-v128.md`

## Changes

- `packages/worldgen/src/overview/wasm/overview-kernel.wat` (recompiled to `overview-kernel.wasm` & `bytes.ts`, `4,036 B <= 4,096 B`, 0 imports):
  - Vectorized Stage 1 (`SCR_SNORM` + `SCR_X`) across adjacent `(x, x+1)` texel pairs using `f64x2` `v128` arithmetic and branchless `v128.bitselect` period wrapping.
  - Vectorized Stage 2 (3-octave periodic builder `fbm2`) across `(x, x+1)` pairs in `f64x2` `v128` SIMD, retaining scalar gradient registers (`$gx00..$gy11Sy`) with `$splatFx` tracking so shared cells incur zero hashes/splats and boundary crossings never double-hash or spill to memory.
  - Split Stage 3 into `3a` (`f64x2` `heightM`, `f32x4.demote_f64x2_zero` paired `OUT_HEIGHTS` `i64.store`, and `xP` stored into `SCR_FBM`/`SCR_X`) + flat scalar `3b` Voronoi lookup, and vectorized `$fillProvCol` row hashing (`cy = iy-1, iy, iy+1`) in `i32x4` `v128` SIMD (`[4560..4575]` scratch).
  - Preserved `0-ULP` bit-exact parity (`assertOverviewBitExact` across `Int32Array` `heights` + `Uint8Array` `albedo`) across all ring presets, PoT (`4096x16`), non-PoT odd-tail multi-chunk (`4157x15`), and `wrecked@512x32`.

## Measurements

### `vitest bench` (`overview(512x32)`, `packages/worldgen/src/life/life.bench.ts`)

| Variant | Before (`1d159ce01`) | After (`4,036 B` `v128` SIMD) | Notes |
| --- | --- | --- | --- |
| `overview(512x32) wasm` | `min=0.5708 ms`, `p75=0.6131 ms`, `mean=0.6161 ms` (`1,658.24 hz`) | `min=0.5261 ms`, `p75=0.5925 ms`, `mean=0.5922 ms` (`1,745.05 hz`, `68.29x` vs TS `40.4462 ms`) | `canSkipSpan` is false at `512` (`provincePeriodS >= 256`), so Voronoi `$dLp` dominates |

### `wasm.test.ts` (`measureBudget`, full ring-width 8-row bands)

| Preset & Resolution | Before (`fc9811322`) | After (`4,036 B` `v128` SIMD) | Speedup |
| --- | --- | --- | --- |
| `great (16384x32)` | `20.19 ms eq` (`15.45x` vs TS) | `15.13 ms eq` (`20.46x` vs TS) | **`1.33x` faster WASM** |
| `tuned (8192x64)` | `12.10 ms eq` (`26.93x` vs TS) | `8.01 ms eq` (`38.64x` vs TS) | **`1.51x` faster WASM** |
| `orbital (8192x32)` | `16.78 ms eq` (`10.15x` vs TS) | `13.16 ms eq` (`11.61x` vs TS) | **`1.28x` faster WASM** |
| `small (4096x64)` | `8.01 ms eq` (`21.47x` vs TS) | `4.98 ms eq` (`32.13x` vs TS) | **`1.61x` faster WASM** |

### Verification

- `node packages/worldgen/src/overview/wasm/build.ts --check`: `overview-kernel.wasm: 4036 bytes (<= 4096)`, committed `.wasm` and `bytes.ts` match `overview-kernel.wat`.
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/overview/`: verified `0-ULP` parity across all presets, `4157x15[2..13]`, `4096x16[0..8]`, and `wrecked@512x32`.
