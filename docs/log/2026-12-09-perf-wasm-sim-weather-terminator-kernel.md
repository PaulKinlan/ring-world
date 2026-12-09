# 2026-12-09 — `perf-wasm-sim-weather-terminator-kernel` (`Refs #736`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`render-terrain`)
- **Branch:** `antigravity/perf-wasm-sim-weather-terminator-kernel` (from `origin/main` `753073c3`)

## Summary

Added a synchronous, zero-import `<= 4,096 B` WebAssembly (`WAT -> WASM`) microclimate solver kernel in `packages/sim/src/weather-terminator/wasm/` to accelerate `evaluateTerminatorMicroclimateInto` and batched spatial grid sampling for Ringworld `squares` and `orbital` lighting regimes, with automatic pure-TS fallback (`evaluateTerminatorMicroclimateIntoTs`) when WebAssembly is unavailable/disabled or for `artificial` brownout/repaired-mask schemes.

## What was changed

- `packages/sim/src/weather-terminator/wasm/terminator-kernel.wat`: Hand-written `f64` kernel implementing atmospheric density attenuation (`$exp`), two-stage Cody-Waite trig (`$rempio2`, `$k_sin`, `$k_cos`), range-reduced `$datan`/`$plate_edge`, shadow-squares & orbital 3-point terminator slope probing, condensation moisture/mist/dew calculation, deterministic periodic `$smooth_wave` gusts, and rim-wall downslope drainage (`evalSample` + 512-element SoA `evalBatch`).
- `packages/sim/src/weather-terminator/wasm/terminator-kernel.wasm` & `bytes.ts`: Compiled with `/opt/homebrew/bin/wat2wasm` via `build.ts` (`4,043 B <= 4,096 B`, zero external imports).
- `packages/sim/src/weather-terminator/wasm/build.ts`: Generator + `--check` verifier enforcing `WebAssembly.validate`, `<= 4,096 B`, and byte-for-byte `bytes.ts` synchronization.
- `packages/sim/src/weather-terminator/wasm/index.ts`: Zero-import synchronous `WebAssembly.Module` runtime, base64 decoder (`atob`-independent), test fallback hooks (`setForceTerminatorTsFallback`, `resetTerminatorWasmForTests`), single-sample `evaluateTerminatorMicroclimateWasmInto`, and 512-chunk `evaluateTerminatorMicroclimateBatchWasmInto`.
- `packages/sim/src/weather-terminator/field.ts`: Preserved pure-TS reference `evaluateTerminatorMicroclimateIntoTs` and routed `evaluateTerminatorMicroclimateInto` through the WASM kernel with transparent TS fallback.
- `packages/sim/src/weather-terminator/wasm/wasm.test.ts`: Added binary size/zero-import/`build.ts --check`/fallback tests, differential parity tests (`< 1e-6`) across `small`/`great`/`bishop`/`orbital`/`vacuum`/`artificial`/`bad-tuning`/`1e15`/`NaN` cases + 512-element SoA batch parity, and Rule-9 `measureBudget` (`@arcward/perfkit`) benchmarks.

## Verification & Measurements

- **Kernel binary size (`build.ts --check`):** `terminator-kernel.wasm` = `4,043 bytes` (`<= 4,096 B`), zero imports, `Buffer.compare === 0` vs `TERMINATOR_KERNEL_WASM_B64`.
- **Single-call microclimate (`measureBudget`, `amber-reach` small squares):**
  - Baseline TS (`weather-terminator.test.ts` pre-patch): `4.56 us/call` (`active stepTerminatorWeather`: `4.12 us/tick`).
  - Post-patch WASM (`weather-terminator.test.ts`): `1.44 us/call` (`active stepTerminatorWeather`: `1.65 us/tick`).
  - Head-to-head `wasm.test.ts` `single(100)`: `wasm=0.0501ms` vs `ts=0.1679ms` (**`3.35x` raw speedup**; Rule-9 10x ceiling `4.0 ms`).
- **512-sample spatial batch (`wasm.test.ts` `batch(512)`):** `wasm=0.0992ms` vs `ts=0.6337ms` (**`6.39x` raw speedup**; Rule-9 10x ceiling `5.0 ms`).
- **Checks run cleanly:**
  - `node packages/sim/src/weather-terminator/wasm/build.ts --check`
  - `pnpm exec biome check packages/sim/src/weather-terminator/ docs/log/2026-12-09-perf-wasm-sim-weather-terminator-kernel.md`
  - `pnpm --filter @arcward/sim exec tsc --noEmit`
  - `pnpm --filter @arcward/sim exec vitest run src/weather-terminator/` (`2/2` files, `11/11` tests PASS)
  - `node tools/check/src/cli.ts`
