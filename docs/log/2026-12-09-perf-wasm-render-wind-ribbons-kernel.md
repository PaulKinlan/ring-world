# Session Log: wind-ribbons-kernel WAT/WASM Placement Kernel

**Date:** 2026-12-09
**Author:** `[antigravity gemini-flash-next]` (`worldgen-terrain`)
**Task / Refs:** `#736` (Paul Request `#13`)
**Branch:** `antigravity/perf-wasm-render-wind-ribbons-kernel`

## Summary

Accelerated `packWindRibbonsInto` in `packages/render/src/wind-ribbons/placement.ts` with a hand-written, zero-import static-memory WebAssembly kernel compiled via `wat2wasm`, keeping a bit-exact (`0`-ULP `Uint32Array`) pure-TypeScript fallback (`packWindRibbonsIntoTs`) when `WebAssembly` is unavailable or `maxOut > WIND_RIBBONS_WASM_MAX_OUT` (`192`).

## Changes

- Added `packages/render/src/wind-ribbons/wasm/wind-ribbons-kernel.wat`: 2 fixed 64 KiB pages (`2 2`) zero-import static-memory WASM module exporting `mem`, `collectWindCandidates` (grid traversal, deterministic hash spawn filter, small-angle Cody-Waite `detCosSmall`/`detSinSmall`, wrap-safe `detFloorMod`/`detDeltaAlong`, Option B O'Neill window-strip exclusion, horizontal range culling, and sample coordinate packing), and `packWindCandidates` (ridge-lift climb, altitude band, near/far smoothstep fade, `f32` `distSq` insertion sort, and sorted instance copy).
- Added `packages/render/src/wind-ribbons/wasm/build.ts` (`wat2wasm` builder + `--check` verifier guarded by `resolveWat2Wasm() !== null`).
- Generated `packages/render/src/wind-ribbons/wasm/wind-ribbons-kernel.wasm` (`3,386 B` <= `4,096 B`) and `packages/render/src/wind-ribbons/wasm/bytes.ts`.
- Added `packages/render/src/wind-ribbons/wasm/index.ts` (pure-JS `B64_LUT` decoder with no `atob`/`Buffer`, synchronous `WebAssembly.Module`/`Instance` initialization, test fallback/reset hooks).
- Added `packages/render/src/wind-ribbons/wasm/wasm.test.ts` (structural budget/zero-import/2-page/`atob`-free checks, `0`-ULP `Uint32Array` parity across Open Ring, Option B banded O'Neill cylinder, Great Ring, slopes, seam wrap `s = 0 / C`, non-finite/airless skips, `WebAssembly === undefined` & capacity fallbacks, and Rule-9 `10x` `@arcward/perfkit` `measureBudget`).
- Updated `packages/render/src/wind-ribbons/placement.ts` with `packWindRibbonsIntoTs` and WASM dispatch in `packWindRibbonsInto` (zero edits to `pass.ts`, `*.wgsl`, `index.ts`, or `packages/core`).

## Verification & Measurements

Run on `antigravity/perf-wasm-render-wind-ribbons-kernel`:

- `node packages/render/src/wind-ribbons/wasm/build.ts --check`: `[wind-ribbons-wasm] --check passed (3386 B <= 4096 B)`
- `pnpm exec biome check packages/render/src/wind-ribbons/placement.ts packages/render/src/wind-ribbons/wasm/`: `Checked 5 files in 10ms. No fixes applied.`
- `pnpm --filter @arcward/render exec tsc --noEmit`: passed (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/wind-ribbons/`: `2 passed (2)` files, `10 passed (10)` tests:
  - `[wind-ribbons-wasm] wasm=0.0473 ms (norm=0.0473 ms, factor=1.00) vs ts=0.0577 ms` (`< 2.5 ms` Rule-9 CI budget)
  - `[wind-ribbons] packWindRibbonsInto CPU norm=0.0181 ms (raw=0.0181 ms, factor=1.00)`
- `node tools/check/src/cli.ts`: all 16 checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene`)
- `pnpm --filter @arcward/web run build`: `1,777` modules transformed, built in `1.87s`
