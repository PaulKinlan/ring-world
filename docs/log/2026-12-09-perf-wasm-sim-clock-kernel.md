# Session log: WASM kernel for `packages/sim/src/clock/clock.ts`

- **Date:** 2026-12-09
- **Tool / Model:** `[antigravity gemini-pro-next]`
- **Branch:** `antigravity/perf-wasm-sim-clock-kernel`
- **Issue:** `Refs #736` (swarm task `#7468` Step 2)

## What was done

1. Authored hand-written zero-import WebAssembly text kernel in
   `packages/sim/src/clock/wasm/clock-kernel.wat` (`clock-kernel.wasm` = **858 bytes**
   `<= 4,096 B`, fixed static 1-page linear memory `65,536 B`, `0` WASM imports, `0` `memory.grow`):
   - Scalar exports: `clamp_time_scale`, `select_time`, `advance_clock_once`.
   - Loop & chunked batch exports (`MAX_CLOCK_BATCH = 2,048`): `advance_clock_steps` (tight
     fixed-dt accumulation matching exact IEEE-754 float64 rounding + overflow breaks),
     `advance_clock_dts` (variable-dt trajectory stepping with per-tick output),
     `advance_clock_batch`, and `clamp_time_scale_batch`.
2. Added `packages/sim/src/clock/wasm/build.ts` (`wat2wasm` compilation,
   `WebAssembly.validate`, `0`-import and `<= 4,096 B` enforcement, `bytes.ts` codegen + `--check`).
3. Added `packages/sim/src/clock/wasm/runtime.ts` with pure-JS `atob`-free `B64_LUT`
   base64 decode, lazy synchronous instantiation, cached static TypedArray views, automatic pure-TS
   fallback when `WebAssembly === undefined` or instantiation fails, and test disable/reset hooks.
4. Minimally wired `packages/sim/src/clock/clock.ts` (`setTimeScale`, `setTime`, `advanceClock`),
   preserving pure-TS `*Ts` references and exporting `advanceClockSteps`, `advanceClockDts`,
   `advanceClockBatch`, and `clampTimeScaleBatch`.
5. Added bit-exact (`Object.is`) differential parity, `WebAssembly === undefined` fallback,
   multi-chunk (`> 2,048`) batch, and `@arcward/perfkit` `measureBudget` tests in
   `packages/sim/src/clock/wasm/wasm.test.ts` (zero `wat2wasm` spawn in tests, Rule-9 constant
   `10x` `normalisedMs` caps, `0` relative speedup assertions, `0` raw `performance.now()`).

## Measurements & Verification

- **WASM binary:** `clock-kernel.wasm` = `858 bytes` (`<= 4,096`), `0` WASM imports, static `1` page (`65,536 bytes`).
- **`node packages/sim/src/clock/wasm/build.ts --check`:** PASS.
- **`pnpm exec biome check packages/sim/src/clock/clock.ts packages/sim/src/clock/wasm/`:** PASS.
- **`pnpm --filter @arcward/sim exec tsc --noEmit -p tsconfig.json`:** PASS.
- **`pnpm --filter @arcward/sim exec vitest run --project node src/clock/`:** PASS (`2/2` test files, `11/11` tests passed; bit-exact `Object.is` across `-0`, `NaN`, `±Infinity`, `1e308` overflow, `Number.MIN_VALUE`, `NaN`-base coercion vs pause preservation, and `2,301`-item multi-chunk batches).
- **`@arcward/perfkit` `measureBudget` (`src/clock/wasm/wasm.test.ts`):**
  - `advanceClockSteps(100,000)`: WASM `0.074ms` (`normalisedMs=0.074ms`) vs TS `0.155ms` (**2.08x speedup**, `< 2ms * 10`).
  - `batch(16 x 4,096)`: WASM `0.283ms` (`normalisedMs=0.283ms`) vs TS `0.318ms` (**1.13x speedup**, `< 2ms * 10`).
- **`node tools/check/src/cli.ts`:** PASS (all 15 repo checks).
- **`pnpm --filter @arcward/web run build`:** PASS (`vite build`, `1,525` modules).
