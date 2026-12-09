# Log — `perf(sim/survival,wasm)`: Zero-Import `3,111 B` WAT/WASM Survival Horizon & Batch Kernel (`Refs #736`)

**Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`)
**Branch / Issue:** `antigravity/perf-sim-survey-survival-wasm` · `Refs #736`

## Profiling Decision (`survey` vs `survival`)

Per `#5529`, benchmarked both freshly-merged `#2210` targets:
- **`packages/sim/src/survey/` (`arch.ts`):** prototyped and timed a `3,629 B` WAT/WASM module with fdlibm-grade `sinCos` + `atan2` + Vieta cylinder intersection + fused `evalArchPanoramaBatch(4x512)`. On Apple M4 Pro Node V8, software WAT `sinCos`/`atan2` measured `0.1912 ms` vs V8 C++ libm TS `0.0908 ms` (`0.48x`), below the `>= 1.8x` bar — dropped `survey/` changes cleanly without committing.
- **`packages/sim/src/survival/` (`model.ts`):** pure algebraic f64 + hazard bitmask stepping (`0` trig ops) yields **`8.84x` raw speedup** on SOA multi-entity batches and **`1.68x–1.83x`** on single-entity horizon integration in WAT/WASM. Kept `stepSurvivalState` inline TS for single-tick `0.00081 ms` calls and wired `stepSurvivalHorizon` + `stepSurvivalBatch` into `packages/sim/src/survival/wasm/`.

## What Was Built

- `packages/sim/src/survival/wasm/survival-kernel.wat` & `survival-kernel.wasm` (**`3,111` bytes**, `<= 4,096 B`, **`0` imports**, 1-page `65,536 B` linear memory) exporting:
  - `computeAlertFromBuf()` — exact alert classification (`0=nominal`, `1=advisory`, `2=warning`, `3=critical`).
  - `stepSurvivalHorizon(ticks, dtS)` — advances `SurvivalState` through `N` steps in linear memory with `0` per-tick JS boundary crossings or allocations.
  - `stepSurvivalBatch(count, dtS)` — steps `<= 512` SOA entity records per chunk while preserving inactive `(flags & 128) === 0` rows unchanged across chunk boundaries.
- `packages/sim/src/survival/wasm/bytes.ts` & `build.ts` — embedded base64 payload + `--check` verifier (`wat2wasm` reproducibility & byte parity).
- `packages/sim/src/survival/wasm/index.ts` — `atob`-free `B64_LUT` decoder, clean pure-TS fallback when `WebAssembly === undefined` or `setForceSurvivalTsFallback(true)`, `runSurvivalHorizonWasm`, and `stepSurvivalBatch`.
- `packages/sim/src/survival/model.ts` — exported `stepSurvivalHorizon` wired through `runSurvivalHorizonWasm` with `stepSurvivalState` loop fallback, preserving all `#2210` zero-hypoxia, `landingSpeedMps = 1e308` overflow, and `NaN` clamp guards bit-for-bit (`0` ULP).
- `packages/sim/src/survival/wasm/wasm.test.ts` — size/`0`-import/`bytes.ts`/`build.ts --check`/`atob = undefined`/`WebAssembly = undefined` cold-fallback tests, harsh/extreme-guard `toEqual` parity against `stepSurvivalState`, `700 > 512` multi-chunk `Buffer.compare === 0` SOA parity, and Rule-9 `measureBudget` tests.

## Measurements (`measureBudget`, Node Vitest)

- Module size: **`3,111` bytes** (`<= 4,096 B` budget, `0` imports).
- `[sim-survival-wasm]` (`packages/sim/src/survival/wasm/wasm.test.ts`):
  - `batch(10x512)`: `wasm=0.0839ms`–`0.1546ms` vs `ts=1.3663ms`–`1.3741ms` (**`8.84x` raw speedup**, `< 2.0 ms` Rule-9 10x ceiling).
  - `horizon(10x1000)`: `wasm=0.1522ms`–`0.1627ms` vs `ts=0.2738ms`–`0.2788ms` (**`1.68x`–`1.83x` raw speedup**, `< 2.5 ms` Rule-9 10x ceiling).

## Checks

- `node packages/sim/src/survival/wasm/build.ts --check` — **PASS (`3,111` bytes `<= 4096`)**
- `pnpm --filter @arcward/sim exec biome check .` — **PASS (`233` files)**
- `pnpm --filter @arcward/sim exec tsc --noEmit` — **PASS**
- `pnpm --filter @arcward/sim exec vitest run src/survival/survival.test.ts src/survival/wasm/wasm.test.ts` — **PASS (`12/12`: `8/8` `survival.test.ts`, `4/4` `wasm.test.ts`)**
- `pnpm --filter @arcward/sim exec vitest run --project node` — **`47` passed, `1` skipped (`src/water/capture.test.ts`); `393` tests passed, `1` skipped (`394` total)**
- `node tools/check/src/cli.ts` — **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`)
- `pnpm exec turbo run typecheck lint --affected` — **PASS (`44/44` tasks)**
