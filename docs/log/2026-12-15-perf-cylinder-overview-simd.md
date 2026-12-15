# 2026-12-15 — Perf: `cylinder-overview-kernel.wat` fixed-width SIMD & linear RAM tightening (`#6711`, `Refs #5376`)

## Goal
Vectorize `packages/worldgen/src/generators/overview-wasm/cylinder-overview-kernel.wat` (`3,875 B`, `0` SIMD, `(memory 6 6)` / `384 KiB`) using fixed-width WASM SIMD (`f64x2` / `i32x4` / `f32x4`, `<= 4,096 B`, `0` Relaxed SIMD, `0` imports) and tighten linear memory pages while preserving exact `0-ULP` `f32` height and byte-exact `RGBA8` parity with pure TypeScript across `oneill-habitat-v1`, `oneill-banded-v1`, and `topopolis-v1`.

## Changes
- `packages/worldgen/src/generators/overview-wasm/cylinder-overview-kernel.wat`, `.wasm`, `bytes.ts`:
  - Unified `$accumMacro` + `$accumLocalDual` into `$accumNoise` (`doDual=0` macro fbm2; `doDual=1` fused local hills fbm2 + ridged2) with octave-level contiguous cell/window span grouping (`SCR_SPAN_END`), `i32x4` 4-corner gradient hashing (`$hash4Grad`), hoisted gradient splats per span, and branchless `f64x2` inner pairs (`$pairLp`) + 1-col tail.
  - Vectorized Stage-3 shading in `f64x2`: `macro` / `localH` normalization, Topopolis 4-river min distance (`$floorMod` branchless `f64x2`), Hermite `$smoothstep2`, habitat/banded stream channel + shoulder shelf blend, and packed `f32x4.demote_f64x2_zero` height stores + `$classifyMatRgba`.
  - Tightened static linear memory from `(memory 6 6)` (`393,216 B` / `384 KiB`) to **`(memory 3 3)` (`196,608 B` / `192 KiB`, `-50%` RAM)** while preserving full `cw <= 512, rh <= 64` blocks (`MAX_BLOCK_TEXELS = 4,096`) via mutually exclusive `COL_SNORM` / `COL_SHOULDER_SHELF` aliasing and sequential `OUT_HEIGHTS` / `OUT_ALBEDO` aliasing over consumed `BUF_HILLS` / `BUF_RIDGES`.
  - Binary metrics (`build.ts --check`, `wasm-objdump`): **`4,045 B <= 4,096 B`**, **`0` imports**, **`256` fixed-width SIMD ops**, **`0` Relaxed SIMD ops**.
- `packages/worldgen/src/generators/overview-wasm/runtime.ts` (`586` LOC `<= 600`):
  - Updated `MAX_BLOCK_TEXELS = 4096` and `(memory 3 3)` offsets (`OFF_OUT_HEIGHTS = 98304`, `OFF_OUT_ALBEDO = 131072`, shared `OFF_COL_SNORM = OFF_COL_SHOULDER_SHELF = 26784`), deduplicated `syncOctaveH0`, and wired shared `createWasmIdleController` (`disposeCylinderOverviewWasmInstance()`, zero `Date.now()`).
- `packages/worldgen/src/generators/overview-wasm/wasm.test.ts` (`243` LOC):
  - Added assertions verifying `3 * 65536` (`196,608 B`) linear memory, `disposeCylinderOverviewWasmInstance()` instance release (`0 B` idle) while retaining cached `WebAssembly.Module`, and bit-exact regeneration.

## Measurements (`4096×64`, `wasm.test.ts` via `@arcward/perfkit` `measureBudget`)
| World Generator | Pure TS (est.) | Baseline Scalar WASM | SIMD WASM (`3/3` pages) | Norm (`BUDGETS.overviewMs = 300 ms`) | Speedup vs TS / Scalar WASM |
| --- | ---: | ---: | ---: | ---: | ---: |
| `oneill-habitat-v1` | `327.83 ms` | `5.83 ms` | **`3.79 ms`** | `3.19 ms` (`1.21x`) | **`86.6x`** / **`1.54x`** |
| `oneill-banded-v1` | `186.34 ms` | `3.46 ms` | **`2.42 ms`** | `2.42 ms` (`1.00x`) | **`76.9x`** / **`1.43x`** |
| `topopolis-v1` | `351.49 ms` | `8.73 ms` | **`4.80 ms`** | `4.80 ms` (`1.00x`) | **`73.3x`** / **`1.82x`** |

- **0-ULP Parity:** `expectOverviewBitExact` passed (`Uint32Array` `f32` height bit equality + byte-exact `RGBA8` albedo across `oneill-habitat-v1`, `oneill-banded-v1`, `topopolis-v1`, `640×24`, `333×41 [7, 29]`, `128×16 [8, 8]` / `[12, 40]`, Rama, wet/dry `oceanFraction`, odd `bands: 3`, and `WebAssembly === undefined` / `lacunarity !== 2` TS fallback).

## Verification
- **Targeted Stage 1 (`0` Chromium):**
  - `npx biome check packages/worldgen/src/generators/overview-wasm`: `4` files, `0` warnings / `0` errors (`12ms`).
  - `node packages/worldgen/src/generators/overview-wasm/build.ts --check`: `4045 B <= 4096 B, 0 imports` (`SIMD_OPS=256`, `RELAXED_OPS=0`).
  - `pnpm --filter @arcward/worldgen test`: `203 passed | 1 skipped (204)` files / `1,054 passed | 1 skipped (1,055)` tests (`55.70 s`; `1` pre-existing `describe.skipIf(!dir)` in `overview/picture.test.ts`; `generators/overview-wasm/wasm.test.ts` `4/4` passed).
  - `pnpm --filter @arcward/tool-check test`: `31/31` files / `233/233` tests passed (`8.78 s`).
- **Stage 1 (`0` Chromium, `b02151166`):** `pnpm check passed on b02151166 in 99 s` (`24/24` repo checks in `3.4 s`, `17/17` tasks, `@arcward/worldgen:test:node` `180 passed | 1 skipped (181)` / `1,020 passed | 1 skipped (1,021)`, `@arcward/web:test:node` `476/476` / `2,909/2,909`, `bundle-budget: passed`).
- **Stage 2 (merged onto `origin/main@4217ec5bc` at `a0684e25c`, `Workers Builds: arcward` `completed / success`):** `pnpm check passed on a0684e25c in 95 s` (`24/24` repo checks in `6.5 s`, `17/17` Node/lint/typecheck/build tasks incl. `@arcward/sim` `121+1s/122`, `@arcward/collector` `88/88`, `@arcward/web` `476/476`, `@arcward/worldgen:test:node` `180+1s/181`, `bundle-budget: passed`; full `@arcward/worldgen:test:browser` **`23/23` files / `34/34` tests** in `2.82 s`).
