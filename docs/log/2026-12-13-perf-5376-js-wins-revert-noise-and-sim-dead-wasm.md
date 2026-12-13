# 2026-12-13 — Design 70 `JS_WINS_REVERT` Dead/Slow-WASM Cleanup (`@arcward/noise` & `@arcward/sim/{ecology,soaring,survival}`)

- **Issues:** `Refs #5376`
- **Branch:** `antigravity/perf-5376-js-wins-revert-noise-and-sim-dead-wasm`
- **Agent:** `[antigravity gemini-4-hydrogen]`

## Summary

Acting on Wave 38 empirical Design 70 lifecycle & `ABBA` V8 ground-truth benchmarks (`#5641` / `#5638`), removed all 6 dead/tree-shaken/slow `.wasm` kernels across `@arcward/noise` and `@arcward/sim/{ecology,soaring,survival}` while preserving pure-TS APIs, deterministic `0-ULP` parity, and CPU budgets:

1. **`@arcward/noise` (`3` dead WASMs removed: `noise-fractal`, `noise-tile`, `noise-warp`, `-9,530 B` raw `.wasm`, `-8` pages / `-512 KiB/thread`):**
   - Verified zero external callers of WASM-specific `@arcward/noise` exports (`*Wasm`, `getNoise*Wasm*`, `seedNoiseWasmModules`, `isNoiseWasmAvailable`), while `packages/worldgen/src/weather/field.ts` calls `fbm2Tile`.
   - Replaced `packages/noise/wasm/**` and `packages/noise/src/wasm/**` with single-module pure-TS `packages/noise/src/batch.ts` (`431 <= 600` LOC) preserving `fbm2Batch`, `fbm2Tile`, `ridged2Batch`, `ridged2Tile`, `warp2Batch`, and `warp2Tile` with `0-ULP` IEEE-754 parity (`packages/noise/src/batch.test.ts`).
   - Updated `packages/noise/src/index.ts`, `packages/noise/workbench/{index.html,main.ts}`, `packages/noise/src/workbench.test.ts`, `packages/noise/src/lifecycle.bench.ts` (`0` WASMs / pure-TS baselines), `packages/noise/package.json`, and `packages/noise/AGENTS.md`.
2. **`@arcward/sim/ecology` (`ecology-kernel.wasm` removed: `2` initial pages / `256` max):**
   - Replaced `packages/sim/src/ecology/wasm/**` with pure-TS `packages/sim/src/ecology/batch.ts` (`210 <= 600` LOC) + `packages/sim/src/ecology/batch.test.ts`, and removed dead `markSimEcologyGridDirty` calls from `packages/sim/src/ecology/state.ts`.
3. **`@arcward/sim/soaring` (`soaring-kernel.wasm` removed: `1` page + eager top-level base64 decode):**
   - Inlined `hypot2` and `wrapDeltaAngle` into `packages/sim/src/soaring/computer.ts` (`540 <= 600` LOC), expanded `packages/sim/src/soaring/soaring.test.ts` edge assertions, and deleted `packages/sim/src/soaring/wasm/**` + `soaring/wasm.test.ts`.
4. **`@arcward/sim/survival` (`survival-kernel.wasm` removed: `1` page, unbounded `maxPages`):**
   - Removed `runSurvivalHorizonWasm` from `packages/sim/src/survival/model.ts`, added `stepSurvivalHorizon` multi-step parity coverage in `packages/sim/src/survival/survival.test.ts`, and deleted `packages/sim/src/survival/wasm/**`.
5. **`@arcward/sim` benchmarks (`sim-tick.bench.ts`, `living-systems.bench.ts`, `movement-and-world.bench.ts`):**
   - Updated WASM counts (`26 -> 23` checked-in kernels; `39 -> 35` pages / `2.19 MiB`; `treeShaken: 4 -> 1`; `unbounded: 8 -> 7`; removed `soaring-kernel.wasm` eager top-level decode — post-`#5660` merge `eagerTopLevelDecode=1`) and pure-TS baselines.
6. **Repo Guard Updates (`tools/check/src/{wasm-simd-fallback.test.ts,wasm-budget.ts}`, coordinator-approved `#13731`):**
   - Updated `SHIPPED_SIMD_KERNELS` (`8 -> 6`) & `PROBE_SCRIPT` to drop the removed `noise` WASMs, swapped `SCALAR_CONTROL_KERNELS` to `packages/detmath/wasm/detmath-elem.wasm` + `pass2-prep-prov.wasm`, and removed `'packages/noise/wasm/noise-tile.wasm'` from `LEGACY_ALLOWED_WASM_IMPORTS` (`@arcward/tool-check`: `22/22` files / `174/174` tests passed in `22.48 s`).

## Verification & Measurements

- **`@arcward/noise` (`lint`, `typecheck`, `test:node`, `bench`):**
  - `tsc --noEmit`: `0` errors; `biome check`: `21` files clean.
  - `test:node`: `5/5` files / `46/46` tests passed (`8.47 s`, including `0-ULP` `batch.test.ts`).
  - `pnpm --filter @arcward/noise bench`: `fbm2 8 octaves = 84.0 ns/call (< 150 ns)`, `fbm2Batch 4096 = 51.3 ns/call`, `ridged2Tile 65x65 = 67.2 ns/call`, `fbm2Tile 65x65 = 109.0 ns/call`.
  - `@arcward/worldgen` weather regression check (`weather/wasm/wasm.test.ts`, `weather.test.ts`): `2/2` files / `12/12` tests passed in `2.76 s` (`sampleWeatherBand(1024x32)` = `1.0759 ms`, `0.1982 ms` norm `<< 6.0 ms`).
- **`@arcward/sim` (`lint`, `typecheck`, `test:node`, `bench`):**
  - `tsc --noEmit`: `0` errors; `biome check`: `423` files clean.
  - `test:node`: `100 passed | 1 skipped (101)` files / `799 passed | 1 skipped (800)` tests (pre-existing `water/capture.test.ts` skip).
  - `pnpm --filter @arcward/sim bench` (re-verified post-`fab391671` merge): `3/3` files / `18/18` tests passed in `9.59 s` (`23` sim WASMs `35 pg / 2.19 MiB`, `unbounded=7`, `eagerTopLevelDecode=1`, `treeShaken=1`, `coldSum=0.73 ms`).
- **Off-GPU Strict Check (`--browser=none`, pre-merge `712ddf038`):** `22/22` repo checks + `20/20` uncached Turbo tasks PASS in `246 s`; final exact-head full `--strict` (including Chromium) recorded on the PR comment.
