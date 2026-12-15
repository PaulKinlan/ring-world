# 2026-12-15 — Perf: Vectorize digging Surface Nets WAT/WASM (`#6723`)

Refs #5376  
Closes #6723

## Summary

Applied `ALGO_TS_FIRST` pure-TS optimizations to `packages/render/src/digging/surface-nets.ts` and vectorized `packages/render/src/digging/wasm/surface-nets.wat` with WebAssembly fixed-width 128-bit SIMD (`48` `0xfd` instructions, `0` Relaxed SIMD, `0` imports, `4,091 B <= 4,096 B`) while maintaining 0-ULP bit-exact parity (`f64` surface-nets crossing, trilinear gradient normal, and quad diagonal selection) and tightening linear WASM memory bounds from `(memory 1 4096)` (`256 MiB`) to `(memory 1 128)` (`8 MiB`, `-96.9%` max cap).

## Files Changed

- `packages/render/src/digging/surface-nets.ts` (`804` LOC, under `807` LOC allowlist):
  - Added an aligned 4-byte `Int32Array` sign-bit fast path to `hasZeroCrossing` for `Int8Array` chunks (`sign === 1`, 4-byte aligned), and dispatched `hasZeroCrossing` upfront in `meshDensityChunk` before copying chunk buffers into WASM linear memory.
  - Hoisted row offsets (`row00`/`row01`/`row10`/`row11`) and carried right-face SDF values (`v1`/`v3`/`v5`/`v7`) and `rightMask` across `+s` in Pass 1 (`meshDensityChunkTs`), plus skipped empty cells (`vC < 0`) immediately in Pass 2.
  - Deduplicated validation helpers into `validateDensityChunk`.
- `packages/render/src/digging/wasm/surface-nets.wat`, `surface-nets.wasm`, `bytes.ts`:
  - Tightened `(memory (export "memory") 1 128)` (`8 MiB` ceiling, `-96.9%` vs `4,096` pages).
  - Replaced scalar `step = 1` scans in `$pass1` with 16-voxel `i8x16.bitmask` skip (`sign = +1`, skipping 15 uniform cells in one iteration) and 4-voxel `f32x4.mul` + `f32x4.ge` + `i32x4.all_true` / `v128.any_true` skip (skipping 3 uniform cells), while preserving carried right-face samples across `+s` via single pointer `$p` and loop-invariant row offsets `$d01`/`$d10`/`$d11`.
  - Replaced `bounds[0..1, 3..4]` scalar `$update_bound` calls with `f64x2.splat`/`f64x2.replace_lane`/`f64x2.min`/`f64x2.max`.
  - Vectorized Pass-2 empty-cell skipping (`i32x4.bitmask === 15`, 4 cells per step).
  - Kept all `12`-edge crossings, trilinear normals, `dist_sq`, and `push_tri` math in exact scalar `f64` for bit-exact parity with `meshDensityChunkTs`.
- `packages/render/src/digging/wasm/runtime.ts`:
  - Updated `MAX_WASM_MEMORY_BYTES` to `128 * 65_536` (`8 MiB`) to match `(memory 1 128)`.
  - Preserved `createWasmIdleController` idle release (`0` `Date.now()`).
- `packages/render/src/digging/surface-nets.test.ts`:
  - Updated 128-page (`8 MiB`) memory ceiling assertions (`mem.grow(128)` throws `RangeError`) and asserted `surface-nets.wasm` stays `<= 4,096 B` and contains fixed-width `0xfd` SIMD instructions.

## Design 70 & Budget Accounting

- Binary size: `4,091 B <= 4,096 B` synchronous `new WebAssembly.Module` cap (`node packages/render/src/digging/wasm/build.ts --check` passes).
- Opcodes (`wasm2wat` verification): `48` fixed-width SIMD instructions (`f64x2.*`, `f32x4.*`, `i8x16.bitmask`, `i32x4.*`, `v128.*`), `0` Relaxed SIMD (`0` `relaxed_*`), `0` imports.
- Linear memory: `(memory 1 128)` = `64 KiB` initial, `8 MiB` maximum (`-96.9%` vs `256 MiB`); `32^3` worst-case checkerboard uses `~3.3 MiB`.
- God-file check: `packages/render/src/digging/surface-nets.ts` is `804` LOC (`<= 807` LOC allowlist).
- No Chromium launched during Stage-1 off-GPU implementation (`--browser=none`).

## Pure-Node Benchmark (Vite SSR, 9-round median)

Measured against `origin/main` baseline (`surface-nets.wasm`: `4,079 B`, `0` SIMD, `memory 1 4096`):

| Case | Baseline TS | Opt TS | Baseline WASM | Opt Raw WASM | Opt Dispatch (`meshDensityChunk`) | Dispatch vs Base WASM | Opt Disp vs Opt TS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `32^3-empty-i8` | `26.1 us` | `8.7 us` | `26.3 us` | `25.4 us` | `8.6 us` | **3.06x** | `1.01x` |
| `32^3-empty-f32` | `50.7 us` | `21.7 us` | `237.7 us` | `43.1 us` | `21.6 us` | **11.00x** | `1.00x` |
| `32^3-flat-i8` | `450.0 us` | `383.7 us` | `88.7 us` | `83.0 us` | `88.8 us` | `1.00x` | **4.32x** |
| `32^3-flat-f32` | `612.6 us` | `396.6 us` | `294.6 us` | `98.0 us` | `111.1 us` | **2.65x** | **3.57x** |
| `32^3-cavity-i8` | `877.1 us` | `625.1 us` | `176.2 us` | `154.9 us` | `157.8 us` | **1.12x** | **3.96x** |
| `32^3-cavity-f32` | `912.9 us` | `611.2 us` | `407.1 us` | `157.4 us` | `168.2 us` | **2.42x** | **3.63x** |
| `32^3-noisy-i8` | `847.6 us` | `709.2 us` | `165.6 us` | `179.2 us` | `178.7 us` | `0.93x` | **3.97x** |
| `32^3-noisy-f32` | `849.1 us` | `698.4 us` | `376.2 us` | `184.6 us` | `194.3 us` | **1.94x** | **3.60x** |
| `16^3-noisy-i8` | `161.4 us` | `167.7 us` | `36.0 us` | `41.8 us` | `42.6 us` | `0.85x` | **3.94x** |
| `16^3-noisy-f32` | `164.3 us` | `170.3 us` | `66.0 us` | `47.5 us` | `50.0 us` | **1.32x** | **3.41x** |

## Verification (Stage-1, Off-GPU)

- `node packages/render/src/digging/wasm/build.ts --check` — passed (`4,091 B <= 4,096 B`)
- `pnpm --filter @arcward/render exec vitest run --project node src/digging/surface-nets.test.ts src/digging/pass.test.ts src/digging/atlas-pool.test.ts src/wasm-idle.test.ts` — passed (`39/39` tests; `m2-digging-mesh` best `0.251 ms`, `0.233 ms` scaled vs `2 ms` budget)
- `pnpm --filter @arcward/tool-check exec vitest run src/wasm-simd-fallback.test.ts` — passed (`2/2` tests)
- `TURBO_FORCE=true pnpm check --strict --browser=none` — passed on `49a6c54ba` in `39 s` (`24/24` repo checks, `7/7` Turbo tasks, `bundle-budget: passed`)

## Verification (Stage-2, With Chromium WebGPU + Visual Baseline)

- `env -u CI pnpm check --strict` (on code commit `63bb27dbc`, `origin/main@fa5ab55cc` merged cleanly, `MAIN_AHEAD_BY=0`):
  - `pnpm check passed on 63bb27dbc in 84 s` (`repo checks: passed in 4.4 s`, `@arcward/render:test:browser`: `180 passed | 1 skipped (181)` files / `564 passed | 1 skipped (565)` tests in `48.31 s` under `apple · metal-3`, `bundle-budget: passed`)
- `env -u CI pnpm --filter @arcward/tool-bench test:browser` (on `63bb27dbc`, `apple · metal-3`):
  - `17/17` passed in `22.81 s` (`ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.93%`, `ref-into-the-ground` `0.07%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.02%`; intermittent `ref-high-day` settle timing flake filed separately as `#6730`).
- `Workers Builds: arcward` — passed (`1m10s`) on code commit `63bb27dbc`.
