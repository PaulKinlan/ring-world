# Session Log — Vectorize `desert-dunes`, `canyon-rift`, and `basalt-columns` WASM Kernels with Fixed-Width SIMD (#6736)

- **Date:** 2026-12-15
- **Issue:** #6736 (Refs #5376, #736, #2219, #5829, Design 70)
- **Branch:** `antigravity/perf-generators-dunes-canyon-basalt-simd`

## Summary

Vectorized the three 2-page static terrain generator kernels in `@arcward/worldgen` (`desert-dunes-kernel.wat`, `canyon-rift-kernel.wat`, `basalt-columns-kernel.wat`) with fixed-width WebAssembly 128-bit SIMD (`i32x4`, `f64x2`, `f32x4`, zero Relaxed SIMD, zero imports) while preserving 0-ULP bit-for-bit IEEE-754 parity with the pure TypeScript reference implementations and wired deterministic `1,000 ms` idle disposal (`createWasmIdleController`, `.unref()`) across all three `runtime.ts` modules.

## Changes

1. **Fixed-width 128-bit SIMD across Perlin noise & normalization (`$accumFbm` / `$accumField`):**
   - Replaced 4 sequential scalar `$gIdx` calls on cell changes with one `i32x4` `$hash4GradMix` vector avalanche over contiguous `[hx0, hx1]` pairs (`COL_HPAIR`, `v128.load64_splat`).
   - Added contiguous column tables (`COL_SPAN_END`, `COL_HPAIR`, `COL_TX`, `COL_SX`, `COL_U`) and grouped consecutive columns sharing the same `(hx0, hx1)` gradient cell so `$pairLp` processes two columns in parallel via `f64x2` (with precomputed span-invariant `gy*ty` / `gy*sy` terms and a 2-lane vertical `f64x2` dot/lerp path for odd/single-column spans).
   - Vectorized the `4,489`-sample octave normalization loop across `4,488` (`2,244` `f64x2` pairs) + `1` trailing sample, eliminating `2 * 4,489` scalar `$clamp` calls per FBM pass.
2. **Fixed-width `f64x2` / `f32x4` surface evaluation & packing:**
   - `desert-dunes-kernel.wat`: Added branchless `f64x2` `$smoothstep2`, `$floorMod1_2`, `$asymmetricDuneWave2`, `$evalDunesH2` (paired `col = 0..64` step `2` + trailing `col = 66` sharing `$evalDunesH2`), `f32x4.demote_f64x2_zero` + `v128.store64_lane` height stores, and vector `f64x2.min`/`f64x2.max` tracking.
   - `canyon-rift-kernel.wat`: Added `f64x2` `$evalCanyonCarve2` (branchless terracing via `v128.bitselect`, eliminating 5 scalar `$smoothstep` calls per pixel across `4,488 + 1` samples), paired `$outColLp` detail combination, `f32x4.demote_f64x2_zero` stores, and vector `minH`/`maxH` tracking.
   - `basalt-columns-kernel.wat`: Vectorized the `4,489`-sample `$stkLp` stack field collapse via `f64x2`, added `$evalBasaltH2` for paired `$outColLp` + trailing `col = 66` evaluation, `f32x4.demote_f64x2_zero` stores, and vector `minH`/`maxH` tracking.
3. **Bounded memory & idle instance disposal (`runtime.ts`, `wasm.test.ts`):**
   - Preserved static `(memory (export "mem") 2 2)` (`128 KiB`, `0 memory.grow`).
   - Wired `createWasmIdleController` (`disposeDesertDunesWasmInstance`, `disposeCanyonRiftWasmInstance`, `disposeBasaltColumnsWasmInstance`, `idleController.touch()` per tile evaluation, `idleController.clear()` in `reset*WasmForTest`) so idle 2-page instances release cleanly while keeping compiled `WebAssembly.Module` instances cached.
   - Expanded `wasm.test.ts` in all three directories to assert `0xfd` fixed-width SIMD opcodes, `0` Relaxed SIMD (`relaxed_*`), `0` `Date.now` calls, `mem.grow(1)` `RangeError`, fake-timer idle release + explicit disposal, and `0-ULP` parity.

## Measurements

### Binary size & opcode audit (`wasm2wat`, `build.ts`)

| Kernel | Baseline `.wasm` | SIMD `.wasm` | Cap | Relaxed SIMD | Imports | Static memory |
| --- | --- | --- | --- | --- | --- | --- |
| `desert-dunes-kernel.wasm` | `2,683 B` | `3,841 B` | `<= 4,096 B` | `0` | `0` | `2/2` pages (`128 KiB`) |
| `canyon-rift-kernel.wasm` | `2,746 B` | `3,994 B` | `<= 4,096 B` | `0` | `0` | `2/2` pages (`128 KiB`) |
| `basalt-columns-kernel.wasm` | `2,772 B` | `3,990 B` | `<= 4,096 B` | `0` | `0` | `2/2` pages (`128 KiB`) |

### Tile evaluation speed (`bishop` preset, Vite SSR pure-Node 9-round median `generateTile`)

| Generator | Coord | Pure TS | Scalar WASM (baseline) | SIMD WASM (after) | WASM delta | vs Pure TS |
| --- | --- | --- | --- | --- | --- | --- |
| `desert-dunes-v1` | `L0 { ts: 3, tu: 0 }` | `7.925 ms` | `0.225 ms` | `0.161 ms` | `-28.4%` | `49.1x` |
| `desert-dunes-v1` | `L6 { ts: 0, tu: 0 }` | `5.306 ms` | `0.183 ms` | `0.143 ms` | `-21.9%` | `37.1x` |
| `canyon-rift-v1` | `L0 { ts: 3, tu: 0 }` | `16.488 ms` | `0.322 ms` | `0.209 ms` | `-35.1%` | `78.7x` |
| `canyon-rift-v1` | `L6 { ts: 0, tu: 0 }` | `11.141 ms` | `0.228 ms` | `0.164 ms` | `-28.1%` | `67.8x` |
| `basalt-columns-v1` | `L0 { ts: 3, tu: 0 }` | `9.314 ms` | `0.192 ms` | `0.140 ms` | `-27.1%` | `66.5x` |
| `basalt-columns-v1` | `L6 { ts: 0, tu: 0 }` | `6.542 ms` | `0.151 ms` | `0.118 ms` | `-21.9%` | `55.6x` |

## Verification

- `node --experimental-strip-types packages/worldgen/src/generators/{desert-dunes,canyon-rift,basalt-columns}-wasm/build.ts --check`: pass (`3/3`).
- Targeted Vitest Node suite (`8` files, `27` tests: `desert-dunes-wasm/wasm.test.ts`, `canyon-rift-wasm/wasm.test.ts`, `basalt-columns-wasm/wasm.test.ts`, `dunes-icecap.test.ts`, `mesa-basalt.test.ts`, `wasm-memory-bounds.test.ts`, `wasm-idle.test.ts`, `volume/wasm-simd.test.ts`): `27/27` passed (`0-ULP` parity).
- Stage 1 off-GPU check (`TURBO_FORCE=true pnpm check --strict --browser=none` on `005a29fe8`): `pnpm check passed on 005a29fe8 in 100 s` (`repo checks: passed in 4.1 s`, `17/17` tasks, `@arcward/worldgen:test:node` `180 passed | 1 skipped (181)` / `1024 passed | 1 skipped (1025)`, `bundle-budget: passed`).
- Stage 2 full Chromium check (`env -u CI pnpm check --strict` on merged head `456565062`): `pnpm check passed on 456565062 in 91 s` (`repo checks: passed in 4.6 s`, `@arcward/worldgen:test:browser` `23/23` files / `34/34` tests passed in `2.79 s`, `browser tests (full: @arcward/worldgen): passed in 3.6 s`).
