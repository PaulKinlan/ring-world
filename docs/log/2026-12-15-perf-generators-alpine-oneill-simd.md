# 2026-12-15 — Perf: Fixed-Width SIMD for `alpine-fjord-kernel.wat` & `oneill-kernel.wat` (`#6734`, `Refs #5376`)

## Goal
Vectorize both `packages/worldgen/src/generators/alpine-fjord-wasm/alpine-fjord-kernel.wat` (`2,698 B`, `0` SIMD) and `packages/worldgen/src/generators/wasm/oneill-kernel.wat` (`3,391 B`, `0` SIMD) with fixed-width WASM SIMD (`<= 4,096 B`, `0` Relaxed SIMD, `0` imports), tighten static linear memory bounds / idle disposal (`createWasmIdleController`), and preserve exact `0-ULP` height & material parity across all generator and golden tests.

## Changes
1. **`alpine-fjord-wasm/alpine-fjord-kernel.wat`** (`2,698 B -> 3,219 B`, `88` fixed-width SIMD ops, `0` Relaxed SIMD, `0` imports, static `2` pages = `131,072 B`):
   - Added 4-lane `i32x4` `$gIdx4` computing `[i00, i10, i01, i11]` byte offsets in parallel per cell change.
   - Separated column prep arrays (`PREP_HX0`, `PREP_HX1`, `PREP_TX`, `PREP_SX`, `PREP_U`) and paired contiguous same-cell non-edge columns with `f64x2` (`$accumField`).
   - Vectorized `normLp` 2-wide `f64x2` normalization and unit clamping.
2. **`alpine-fjord-wasm/runtime.ts` & `wasm.test.ts`**:
   - Wired `createWasmIdleController(() => { cachedRuntime = null; })` (`touch()` on access & after `evalAlpineFjordTile`), exported `disposeAlpineFjordWasm()` and `getAlpineFjordWasmMemoryBytesForTest()`.
   - Added tests for fixed-width SIMD opcodes, zero Relaxed SIMD, zero `Date.now()`, static 2-page memory cap, and `vi.useFakeTimers()` idle disposal (`131,072 B -> 0 B` at `1,000 ms`) with `0-ULP` re-instantiation parity.
3. **`wasm/oneill-kernel.wat`** (`3,391 B -> 3,771 B`, `133` fixed-width SIMD ops, `0` Relaxed SIMD, `0` imports, static `3` pages = `196,608 B`):
   - Added 4-lane `i32x4` `$hashY4` computing `[i00, i10, i01, i11]` byte offsets in parallel per cell change in both `$accumMacro` and `$accumLocalDual`.
   - Paired 2-column `f64x2` evaluation in `$accumMacro` when `col < 66`, `!COL_WIN`, and cell indices match (`fxI`/`x1I`).
   - Packed Field A (`hills` `fbm2`) + Field B (`ridges` `ridged2`) into `[lane 0, lane 1]` `f64x2` across all `67x67` land columns and all `0..11` octaves in `$accumLocalDual` with zero cell-coherence fallback overhead.
4. **`wasm/runtime.ts` & `wasm.test.ts`**:
   - Wired `createWasmIdleController(() => { cachedRuntime = null; })` (`touch()` in `getOneillTileRuntime()` and `extractOneillTileOutput()`), exported `ONEILL_WASM_MAX_BYTES`, `ONEILL_WASM_MAX_PAGES`, `disposeOneillWasm()`, and `getOneillWasmMemoryBytesForTest()`.
   - Added tests for fixed-width SIMD opcodes, zero Relaxed SIMD, zero `Date.now()`, static 3-page memory cap (`196,608 B`), `build.ts --check`, and `vi.useFakeTimers()` idle disposal (`196,608 B -> 0 B` at `1,000 ms`) with `0-ULP` re-instantiation parity.

## Measurements (Node / Vitest)

| Kernel / Metric | Before (`origin/main`) | After | Delta / Note |
| --- | --- | --- | --- |
| `alpine-fjord-kernel.wasm` size | `2,698 B` | `3,219 B <= 4,096 B` | `88` fixed-width SIMD ops, `0` Relaxed |
| `alpine-fjord-v1` L0 tile (`measureBudget`) | `0.272 ms` (`~50.1x` vs TS) | `0.230 ms` (`~61.1x` vs TS) | `1.18x` faster WASM L0, `0-ULP` parity |
| `alpine-fjord` isolated kernel (`L0` / `L6`) | `0.1978 ms` / `0.2865 ms` | `0.1842 ms` / `0.2321 ms` | `1.07x` L0 / `1.23x` L6 faster |
| `alpine-fjord` idle linear memory | `131,072 B` retained | `131,072 B -> 0 B` (`1,000 ms`) | Re-instantiates identically |
| `oneill-kernel.wasm` size | `3,391 B` | `3,771 B <= 4,096 B` | `133` fixed-width SIMD ops, `0` Relaxed |
| `oneill-habitat-v1` L0 tile (`measureBudget`) | `0.277 ms` (`43.2x` vs TS) | `0.231 ms` (`51.6x` vs TS) | `1.20x` faster WASM L0, `0-ULP` parity |
| `oneill-banded-v1` L0 tile (`measureBudget`) | `0.268 ms` (`46.2x` vs TS) | `0.232 ms` (`54.0x` vs TS) | `1.16x` faster WASM L0, `0-ULP` parity |
| `oneill-kernel` isolated (`L0` / `L6`) | `0.3298 ms` / `0.3970 ms` | `0.2572 ms` / `0.3182 ms` | `1.28x` L0 / `1.25x` L6 faster |
| `oneill` idle linear memory | `196,608 B` retained | `196,608 B -> 0 B` (`1,000 ms`) | Re-instantiates identically |

## Checks
- `node packages/worldgen/src/generators/alpine-fjord-wasm/build.ts --check` (`3,219 B`) & `node packages/worldgen/src/generators/wasm/build.ts --check` (`3,771 B`): passed.
- Stage-1 off-GPU check (`16c750196`): `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` passed in `98 s` (`17/17` Turbo tasks, `@arcward/worldgen:test:node` `180 passed | 1 skipped`, `bundle-budget: passed`); `Workers Builds: arcward` `completed/success` (`id=153021734788`).
- Stage-2 Chromium check (`c1c0bea96`, merged `origin/main@b69451d92`): `env -u CI pnpm check --strict` passed in `156 s` (`@arcward/worldgen:test:browser`: `23/23` files, `34/34` tests in `3.43 s`; `repo checks: 9.7 s`; `bundle-budget: passed`).
