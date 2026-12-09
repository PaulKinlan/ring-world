# `terraced-garden-kernel` WAT/WASM Tile Acceleration (`terraced-garden-v1`, `#736`)

- **Agent:** `[antigravity hydrogen-l-tf-high]` (`ui-craft`)
- **Date:** 2026-12-09
- **Refs:** `#736`, `#2219`, `#2723`
- **Branch:** `antigravity/perf-wasm-worldgen-terraced-garden-kernel`

## What changed

- Added `packages/worldgen/src/generators/terraced-garden-wasm/`:
  - `terraced-garden-kernel.wat` & compiled `terraced-garden-kernel.wasm` (**`2,270 B <= 4,096 B`**, `0` WASM imports, static `2` linear-memory pages = `131,072 B`, `0` `memory.grow`):
    - Generic separable 2D periodic gradient fBM accumulator (`$accumFbm2`) for both `macroFbm` (`builderOctaves`) and `detailH` (`localOctaves`) with per-column `wrap/floor/fade/hashLane` (`67x` instead of `4,489x`), per-row `floor/fade`, and register-cached cell-corner gradients across contiguous same-cell runs.
    - Single-pass terraced-bench, orchard-basin, grand/feeder-canal, `Float32` demotion, exact `f64` `minH`/`maxH` reduction, and material classification with precomputed column/row terms.
  - `build.ts` & generated `bytes.ts` (self-contained `resolveWat2Wasm()` + `--check` verification).
  - `runtime.ts` (lazy synchronous `WebAssembly.Module`/`Instance` init, pure-JS `B64_LUT` `atob`-free decoder, automatic pure-TS fallback when `WebAssembly` is undefined or compilation throws).
  - `wasm.test.ts` (`.wasm`/`.wat`/`bytes.ts` size/page/zero-import/`build.ts --check` integrity, `WebAssembly` missing/CSP fallback, `0` Float32 bit diffs / `Object.is` `minH`/`maxH` / `100%` material parity across `small`, `bishop`, `great`, `islandThree`, `rama`, odd `builderPeriodS = 7`, seams, `islandThree` `L7 ts = 2`, rim/cap walls, levels `0..12`, `NaN`/`-0`, buffer independence, and `@arcward/perfkit` `measureBudget`).
- Minimal wiring in `packages/worldgen/src/generators/terraced-garden-v1.ts` inside `gardenGenerateTile`.

## Measurements & Verification

- **Binary budget:** `terraced-garden-kernel.wasm` = **`2,270 B`** (`<= 4,096 B`), `0` WASM imports, `2` static memory pages (`131,072 B`).
- **L0 tile performance (`terraced-garden-v1` on `bishop`):**
  - `terraced-garden-wasm/wasm.test.ts`: WASM **`0.171 ms`** (`normalisedMs = 0.171 ms < 200 ms` Rule-9 `10x` cap; vs pure-TS `7.473 ms`).
  - `fjord-garden.test.ts`: `terraced-garden-v1` L0 tile **`0.18 ms`** (`normalisedMs`, real budget `20 ms`, CI cap `200 ms`).
- **Checks run on final commit:**
  - `pnpm exec biome check` on `terraced-garden-v1.ts` and `terraced-garden-wasm/`
  - `node packages/worldgen/src/generators/terraced-garden-wasm/build.ts --check`
  - `pnpm --filter @arcward/worldgen exec tsc --noEmit -p tsconfig.json`
  - `pnpm --filter @arcward/worldgen exec vitest run --project node src/generators/`
  - `node tools/check/src/cli.ts`
  - `pnpm --filter @arcward/web run build`
