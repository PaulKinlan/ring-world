# 2026-12-09 — Harden `@arcward/worldgen` weather guards & WASM bounds (`Refs #1644`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`render-trees`)
- **Branch:** `antigravity/fix-worldgen-weather-guards`
- **Scope:** Strictly `packages/worldgen/src/weather/{field,wasm/runtime,wasm/point-runtime,weather.test,wasm/wasm.test,wasm/point-wasm.test}.ts` (dropped `lore/` per coordination alert `#5320` to stay 100% disjoint from `#2243`). Zero edits to `index.ts`, `public.ts`, `golden-cases.ts`, `golden*.test.ts`, `.wat`/`.wasm`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows/**`.

## Summary of Changes

1. **`packages/worldgen/src/weather/field.ts`**:
   - Added plain-object guards (`isPlainObject` rejecting `null`, primitives, and `Array.isArray`) on `ctx`, `ctx.spec`, `pos`, `light`, `out`, `outCloud`, and `outPrecip` (`RangeError` on invalid `ctx`/`out`/buffers/dimensions; safe `0`/default sanitization on nullish/array `pos` and `light`, fixing `light === null` `TypeError`).
   - Added `normZero` (`-0 -> +0`) at `weatherInto` and `sampleWeatherBand` input boundaries without altering valid finite float arithmetic order or `golden.test.ts` outputs.
   - Sanitized `getWeatherState(ctx)` fields (`gravityG`, `circumferenceM`, `widthM`, `halfWidthM`, `atmosphere?.haze`, `climate.ns`, `climate.windSign`, `season.*`, `spec.seed`) and `climateScratch`/`climate.seaLevelTempC` finiteness before entering TS or WASM evaluation.
   - Enforced `Number.isSafeInteger(total)` in `sampleWeatherBand` and guarded malformed `ns`/`nu`/`rainGrid` lengths and non-finite `rainGrid`/`bandSyn` values in `sampleWeatherBandTs`.

2. **`packages/worldgen/src/weather/wasm/runtime.ts`**:
   - Replaced `(n + 7) & ~7` in `align8(n)` with overflow-safe `Math.ceil(n / 8) * 8`.
   - Validated `rainGrid` shape, safe integer `rainLen`/`total`, and `endBytes <= MAX_WASM_BYTES`, and wrapped `fillColLut` in `try/catch`.
   - Hardened `tryEvalWeatherBandWasm`: checks `width`/`height`/`ns`/`nu`/`rainNu` matching, buffer `.length`/`.set`, finite positive `halfWidthM`/`demandBase`, finite `rimEffectM`/`baseRainMm`/`seasonWetDelta`, WASM byte bounds, and wraps `evalWeatherBand` in `try/catch` to fall back cleanly to TS instead of trapping.

3. **`packages/worldgen/src/weather/wasm/point-runtime.ts`**:
   - Expanded `isValidConfig` to validate finite scalar config fields (`stateId`, `hazeNorm`, `seasonTempAmpC`, `seasonWetAmp`, `windSign`, `stormCellSize*`, `stormRangeM`, `stormCoreM`, `aspectU`).
   - Added plain-object/non-array guards for `cfg` and `out` and `Number.isFinite` checks across all 13 scalar float arguments passed to `evalWeatherPoint`.

4. **Tests (`weather.test.ts`, `wasm/wasm.test.ts`, `wasm/point-wasm.test.ts`)**:
   - Added regression tests covering nullish/array `ctx`/`pos`/`light`/`out`/`outCloud`/`outPrecip`, dimension multiplication overflow (`1e10 x 1e10`), `-0 -> +0` normalization, degenerate `gravityG`/`haze` specs, mismatched `nu`/non-finite WASM band args, and nullish/NaN point-WASM configs/scalars. Zero raw `performance.now()` added.

## Verification

- `npx biome check packages/worldgen/src/weather/`: PASS (`15` files checked, `0` errors).
- `pnpm --filter @arcward/worldgen exec tsc --noEmit -p tsconfig.json`: PASS (`0` errors).
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/weather/`: **`4/4` test files (`19/19` tests) PASS** (`golden.test.ts` `1/1`, `weather.test.ts` `10/10` with `weatherInto` `305 ns/sample` and `sampleWeatherBand(1024x32)` `0.40 ms`, `wasm/point-wasm.test.ts` `4/4`, `wasm/wasm.test.ts` `4/4`).
- `pnpm --filter @arcward/worldgen exec vitest run --project node`: **`65 passed | 1 skipped (66)` test files, `374 passed | 1 skipped (375)` tests** (`overview/picture.test.ts` is the sole pre-existing skip on `main`; all `golden.test.ts` suites passed).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`).
- `pnpm turbo run typecheck lint --affected`: PASS (`42/42` tasks successful).
- `pnpm --filter @arcward/web build`: PASS (`built in 689ms`).
