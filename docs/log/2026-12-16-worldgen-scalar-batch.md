# Batched Terrain Base-Height WASM Kernel & `evalBaseHeightsInto` (`#6878`)

Date: 2026-12-16
Issue: `#6878` (`Refs #5376`)
Branch: `antigravity/worldgen-scalar-batch-6878`

## Changes Made

1. **`packages/worldgen/src/terrain/wasm/scalar-kernel.wat` & `scalar-kernel.wasm` / `bytes.ts` (`3,959 B <= 4,096 B`):**
   - Added chunked `1,024`-point linear-memory scratch arrays (`BATCH_TS0`, `BATCH_S`, `BATCH_U`, `BATCH_OUT` at byte offsets `10240..43007` inside the bounded 1-page `64 KiB` memory `(memory (export "mem") 1 1)`, preserving `0` Relaxed SIMD and Fixed-Width `v128` SIMD).
   - Exported `evalBaseHeightBatch(count: i32, octaveEnd: i32)` calling `$evalBaseHeight` across `0..min(count, 1024)-1` in a single WASM invocation.
   - Recompiled via `node --experimental-strip-types packages/worldgen/src/terrain/wasm/build.ts` (`3,959 B`, leaving `137 B` below the `4,096 B` synchronous compilation limit).
2. **`packages/worldgen/src/terrain/wasm/scalar-runtime.ts` (`297` LOC):**
   - Exported `SCALAR_BATCH_CHUNK_SIZE = 1024` and `evalBaseHeightBatchWasm(ctx, ts0s, ss, us, count, octaveEnd, out)`.
   - Copies points in chunks of up to `1,024`, rejects non-finite or out-of-range coordinates (`|ts0| >= 1e14`, `|s| >= 1e14`, `|u| >= 1e9`) cleanly without WASM traps, runs `evalBaseHeightBatch`, and copies output via `TypedArray.set` / indexed loop.
   - Preserves `1,000 ms` `createWasmIdleController` idle linear-memory disposal.
3. **`packages/worldgen/src/terrain/layers.ts` (`593` LOC) & `packages/worldgen/src/terrain/public.ts` (`18` LOC):**
   - Extracted shared `evalMacroAndRim`, `evalV1Local`, and `evalBaseHeightV1Point` helpers (`0` duplicated terrain math), keeping `layers.ts <= 600` LOC.
   - Exported `evalBaseHeightsInto` and hoisted pure-TS `evalBaseHeightsIntoTs` (hoisting `assertValidContext`, `resolveTerrainVersion`, `isFusedLocalCommon`, and context fields outside the loop) via `terrain/public.ts` -> generated `packages/worldgen/src/index.ts`.
4. **Tests & Benchmarks (`packages/worldgen/src/terrain/wasm-scalar.test.ts`, `packages/worldgen/src/worldgen.bench.ts`):**
   - Verified `0-ULP` `Object.is` parity with scalar `evalBaseHeightNormalised` across `v1` (`great`, `orbital`, `wrecked`), `v2`, octaves `[0, 1, 12]`, batch sizes `0, 1, 17, 111, 289, 1024, 1500`, `Float64Array` / `number[]`, seams, negative `s`, `-0.0`, non-finite/out-of-bounds mixed batches, forced TS fallback, and post-idle disposal.

## Measured Batch Benchmark Results (`packages/worldgen/src/worldgen.bench.ts`, Vitest `node (bench)`)

| Batch | `ts-scalar` loop | `evalBaseHeightsIntoTs` | `wasm-scalar` loop | `evalBaseHeightsInto` (WASM) | Speedup |
| --- | ---: | ---: | ---: | ---: | --- |
| `111 pt` (`37x3` horizon) | `770.9 us` | `740.7 us` (`1.04x`) | `51.0 us` | `27.7 us` (`36,294 ops/s`) | `1.84x` vs scalar WASM, `27.81x` vs scalar TS |
| `289 pt` (`17x17` local-grid) | `1,981.5 us` | `1,905.9 us` (`1.04x`) | `131.5 us` | `71.9 us` (`13,999 ops/s`) | `1.83x` vs scalar WASM, `27.57x` vs scalar TS |

## Verification

- `node --experimental-strip-types packages/worldgen/src/terrain/wasm/build.ts --check`: `scalar-kernel.wasm` = `3,959 B` (`<= 4,096 B`), matches `.wat`.
- `packages/worldgen` `src/terrain/wasm-scalar.test.ts`: `6/6` passed (`0-ULP` parity verified).
- Stage-1 `pnpm check --strict --browser=none`: see PR check comment.
