# 2026-12-09 WAT/WASM Kernel: `@arcward/worldgen` `features/probe` Waterfall Filter

Tool & model: `[antigravity gemini-flash-next]` (`worldgen-terrain` swarm worker)

## Scope & Decision Summary

- Investigated `@arcward/render` `packages/render/src/parhelic-circle/model.ts` (`382L`): skipped cleanly with zero edits because `packParhelicCircleUniformsInto` is `O(1)` per frame (`frustumRayZRange` evaluates a constant 2x3 corner grid; measured `0.6736 us/call` override pack and `0.0746 us/call` fast-skip in standalone Node V8-JIT), yielding `< 1.2x` speedup vs JS/WASM marshalling overhead.
- Audited `@arcward/worldgen` `packages/worldgen/src/features/probe.ts` (`1,010L`):
  - `baseHeightAtAbs`, `evalStencilHeightsInto`, `evalVistaEye17`, and `snapToStandableNear` already delegate to `features/wasm/features-probe-kernel.wasm` via `./wasm/runtime.ts`.
  - `findCellWaterfall` scans a single `256 m` walking cell's CSR buckets (`0.022-0.076 us/call` in standalone Node V8-JIT) and `probeAdjacentWaterM` performs 4 cardinal probes, neither qualifying for WASM offload.
  - `collectBlockWaterfalls` scans `ProvinceCarve` segment arrays sequentially (`17 bytes/segment` across `flags`, `sa`, `sb`) where >95% of wet/dry river segments fail `SEG_DRY` or `sa[k] - sb[k] < WATERFALL_DROP_M` before geometry/bounds/discharge checks. Standalone Node V8-JIT measurements across `64..8,192` segments showed `1.48x-2.69x` speedups via a chunked WASM candidate prefilter.
- Created a separate synchronous WAT/WASM module in `packages/worldgen/src/features/probe-wasm/` (zero changes to `packages/worldgen/src/features/wasm/`, `packages/worldgen/src/index.ts`, or `packages/core`):
  - `packages/worldgen/src/features/probe-wasm/probe-waterfall-kernel.wat` & `probe-waterfall-kernel.wasm` (**`230 B <= 4,096 B`**, `0` imports, static fixed 2-page `131,072 B` linear memory).
  - `packages/worldgen/src/features/probe-wasm/build.ts` (Linux CI-safe `resolveWat2Wasm(): string | null` + `validateWasmBytes` + entrypoint guard).
  - `packages/worldgen/src/features/probe-wasm/bytes.ts` & `index.ts` (pure-JS `Int16Array(128)` `B64_LUT` decoder, chunked `4,096`-segment fixed-view bridge, TS fallback toggle, `>= 64`-segment crossover threshold).
  - `packages/worldgen/src/features/probe.ts` exports `collectBlockWaterfallsTs` pure-TS reference and routes `collectBlockWaterfalls` (`count >= 64` typed arrays) through chunked WASM prefiltering with zero duplicated emission logic (`emitWaterfallSegmentIfValid`).
  - `packages/worldgen/src/features/probe-wasm/probe-waterfall.test.ts` verifying binary cap, `0` imports, fixed non-growable 2-page memory, 0-ULP parity vs `collectBlockWaterfallsTs` across all 5 ring presets, chunk seams (`4095`, `4096`, `4097`, `8500`), `NaN`/`Inf`/overflow/`-0` edge cases, and Rule-9 budget.

## Measured Performance

- Standalone Node V8-JIT (`bench-real-probe`, `n=64..8,192`, `wfEvery=127`):
  - `n = 64`: `0.192 us/call` -> `0.130 us/call` (`1.48x`)
  - `n = 512`: `1.267 us/call` -> `0.471 us/call` (`2.69x`)
  - `n = 4,096`: `10.617 us/call` -> `5.202 us/call` (`2.04x`)
  - `n = 8,192`: `20.567 us/call` -> `9.736 us/call` (`2.11x`)
- Vitest Rule-9 `measureBudget` (`probe-waterfall.test.ts`, `n=4,096`, budget `0.1 ms` / 10x CI limit `1.0 ms`):
  - `ts=0.0754ms -> wasm=0.0355ms` (`norm=0.0355ms`, `2.12x`; initial isolated run `0.0255ms` / `norm=0.0190ms` / `3.03x`).

## Verification

- `node packages/worldgen/src/features/probe-wasm/build.ts --check` (default and restricted `PATH` without `wat2wasm`): passed (`230 bytes <= 4096`).
- `biome check` on all 5 touched `.ts` files: `Checked 5 files. No fixes applied.`
- `pnpm --filter @arcward/worldgen run typecheck`: passed (`0` errors).
- Restricted-`PATH` `vitest run --project node src/features/probe-wasm src/features/features.test.ts`: `2/2` files, `18/18` passed.
- Full `@arcward/worldgen` `vitest run --project node`: `109 passed | 1 skipped (110)` files (`590 passed | 1 skipped (591)` tests; pre-existing skipped `src/overview/picture.test.ts`).
- `node tools/check/src/cli.ts`: all `17` checks passed.
- `pnpm --filter @arcward/tool-check test`: `10/10` files, `68/68` tests passed.
- `pnpm --filter @arcward/web run build`: `2,047` modules transformed cleanly.
