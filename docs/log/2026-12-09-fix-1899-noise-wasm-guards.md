# 2026-12-09 — `fix(noise/wasm)`: TS-fallback aliasing corruption, pre-alloc tile/batch validation & WASM i64 period trap guards (#1899)

- **Tool / model:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Issue:** #1899
- **Branch:** `antigravity/fix-1899-noise-wasm-guards`

## What changed
1. **`packages/noise/src/wasm/runtime.ts`**
   - Parameterized `overlapsForward(src, dst, chunkSize)` so the scalar TS fallback path (`evalBatchTs`, e.g. `workerd`) checks forward aliasing for any length `> 1` instead of skipping `<= BATCH_CHUNK` (`4096`), eliminating silent corruption of elements `1..n-1` when `out` is a forward-shifted view of `xs` or `ys`.
   - Deferred default `new Float64Array(...)` allocation in `fbm2Tile`, `ridged2Tile`, `fbm2Batch`, and `ridged2Batch` until *after* `validateOctaves()` and `validateTileArgs()` / length checks, and guarded `Number.isSafeInteger(width * height)`.
   - Added `canRunPeriodsInWasm(o, octaveEnd)` (`firstPeriod * 2^(octaveEnd - 1) < 2^64`) and `try/catch` fallbacks around `eval_fractal`, `fill_tile`, and `eval_batch` so huge integer periods (e.g. `1e20`) degrade cleanly to bit-identical TS instead of trapping on `i64.trunc_f64_u`.
   - Hardened `getViews()` to refresh views if `exports.mem.buffer` ever changes.
2. **`packages/noise/src/wasm/wasm.test.ts`**
   - Added regression tests covering TS-fallback small forward-overlapping `xs`/`ys` batches, pre-allocation `RangeError` messages on negative/overflow tile dims, and `1e20` period fallback parity across `fbm2Wasm`, `ridged2Wasm`, `fbm2Batch`, and `fbm2Tile`.

## Checks
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/noise exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/noise exec biome check .`: PASS (`21` files, `0` issues)
- `pnpm --filter @arcward/noise exec vitest run --project node`: PASS (`4/4` files, `48/48` tests, `1.82 s`; `golden/noise.json` 0-ULP PASS; `fbm2Tile = 0.073 ms/tile`, `46.39x` vs TS)
- `pnpm --filter @arcward/noise exec vitest run --project chromium-isolated src/wasm/wasm.browser.test.ts`: PASS (`1/1` file, `3/3` tests, `96 ms`, `0.073 ms/tile`)
