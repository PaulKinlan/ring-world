# Log: `limestone-cenotes-v1` Zero-Import WAT/WASM Terrain Kernel (2026-12-09)

- **Agent:** `[antigravity]` (`render-trees`)
- **Task / Refs:** `#9680` Step 2 (`Refs #736, #2219`)
- **Branch:** `antigravity/perf-wasm-worldgen-limestone-cenotes-kernel` (off `origin/main` `ab313f79`)

## What Was Built

Added a zero-import, `<= 4,096 B` static 2-page WAT/WASM terrain tile generator kernel for `limestone-cenotes-v1` without modifying `registry.ts`, `public.ts`, `packages/core`, or `pnpm-lock.yaml`:

- **`packages/worldgen/src/generators/limestone-cenotes-wasm/limestone-cenotes-kernel.wat`** (`2,689 B` compiled):
  - Fixed static `2`-page (`131,072 B`, `0 memory.grow`) linear memory shared via cached runtime views (`GX/GY[256]`, `H0_BUILDER`, `H0_LOCAL`, `H0_BROAD`, `H0_RIDGE`, column buffers, `BUF_A/B/C[4489]`, `OUT_HEIGHTS` in-place `f32`, `OUT_MAT[4225]`).
  - Exports `[mem, evalLimestoneCenotesTile]`: evaluates `macroFbm`, `detail` (`fbm2`), `pitField` (`broadFbm` via column-prepared `$perlinCell`), `ridgeField` (`ridged2`), subterranean aquifer belt & cenote sinkhole core/rim-ring masks, `minH`/`maxH`, `Float32Array` `67x67` heights, and `Uint8Array` `65x65` materials (`water`, `sand`, `rock`, `grass`) bit-exact with TS.
- **`packages/worldgen/src/generators/limestone-cenotes-wasm/build.ts` & `bytes.ts`**: `wat2wasm` build & `--check` reproducibility verifier (`2,689 B <= 4,096 B`, `0` imports).
- **`packages/worldgen/src/generators/limestone-cenotes-wasm/runtime.ts`**: pure-JS `Int16Array(128)` `B64_LUT` decoder (`0` `atob`, `0` `Buffer`), guarded `evalLimestoneCenotesTileWasm` precomputing per-column `dsin`/`dcos` aquifer-belt terms once per column (`67` iterations) and isolating consecutive output buffers.
- **`packages/worldgen/src/generators/limestone-cenotes-v1.ts`**: routes `cenoteGenerateTile` through `evalLimestoneCenotesTileWasm` while keeping pure-TS fallback intact when WASM is unavailable or inputs exceed safe integer period bounds.
- **`packages/worldgen/src/generators/limestone-cenotes-wasm/wasm.test.ts`**: binary/static-memory/LUT/no-`atob`/no-`Buffer`/`--check` contracts, missing/throwing `WebAssembly` fallback, `0`-ULP `Float32Array` (`Uint32Array`) + `Uint8Array` parity across open presets (`small`, `bishop`, `great`), closed cylinders (incl. non-PoT `L7 ts=2` and `L6 ts=5` wrap), `s = 0 / C` seams, `minH/maxH <= 1e-12`, all 4 material classes, `-0`/`NaN`/zero-octave guards, multi-ring isolation, buffer independence, and `@arcward/perfkit` `measureBudget()` Rule-9 check.

## Verification & Measurements

- **Kernel build (`node packages/worldgen/src/generators/limestone-cenotes-wasm/build.ts --check`):** PASS — `limestone-cenotes-kernel.wasm` = **`2,689 B` (`<= 4,096 B`)**, `0` imports, `2` static pages (`131,072 B`).
- **Biome (`pnpm exec biome check packages/worldgen/src/generators/limestone-cenotes-v1.ts packages/worldgen/src/generators/limestone-cenotes-wasm`):** PASS — `5` files checked, `0` errors.
- **TypeScript (`pnpm --filter @arcward/worldgen exec tsc --noEmit`):** PASS — `0` errors.
- **Targeted generator & parity tests (`pnpm --filter @arcward/worldgen exec vitest run src/generators/limestone-cenotes-wasm/wasm.test.ts src/generators/seastacks-cenotes.test.ts src/generators/nonpot-coarse-lod.test.ts src/generators/generators.test.ts`):** PASS (`4/4` files, `36/36` tests):
  - `[limestone-cenotes-wasm] L0 tile: wasm=0.229 ms (norm=0.229 ms, factor=1.00) vs ts=4.921 ms (~21.4x info; real budget 20 ms, Rule-9 10x cap 200 ms)`.
  - `seastacks-cenotes.test.ts`: `limestone-cenotes-v1 L0 tile: 0.23 ms after runner factor 1.00 (real budget 20 ms)`.
- **Full `@arcward/worldgen` suite (`pnpm --filter @arcward/worldgen exec vitest run`):** `125/126` files passed (`1` pre-existing skipped), `597/598` tests passed (`1` pre-existing skipped), `39.42s`.
- **Repo checks (`node tools/check/src/cli.ts`):** PASS (`17/17`).
- **Web build (`pnpm --filter @arcward/web run build`):** PASS (`3.31s`).
