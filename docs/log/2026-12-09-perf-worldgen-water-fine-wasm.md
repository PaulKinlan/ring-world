# 2026-12-09 — `perf-worldgen-water-fine-wasm` (`#1517`)

- **Tool / Model:** Antigravity `gemini-flash-next` (`[antigravity gemini-flash-next]`)
- **Branch / Issue:** `antigravity/perf-worldgen-water-fine-wasm` (`Closes #1517`)

## Summary

Added a zero-import synchronous hand-written WAT/WASM acceleration kernel (`fine-kernel.wasm`, **3,631 bytes <= 4,096 B**) under `packages/worldgen/src/water/fine/wasm/` accelerating nested fine-lattice hydrology (`sublattice.ts`) and fine river/lake carving bucket preparation (`carve.ts`) while preserving bit-identical `0-ULP` parity and pure-TypeScript fallback behavior (`workerd`-safe).

## Design & Architecture

`fine-kernel.wat` compiles via `wat2wasm` (`packages/worldgen/src/water/fine/wasm/build.ts`) to **3,631 bytes** with zero external imports so `new WebAssembly.Module` succeeds synchronously on browser main threads, Workers, and Node. Four cohesive kernels execute in WASM linear memory (`memory 2 256` with `mem.grow` scaling for larger sub-lattices):

1. **`applySubNoiseAndSea`** (`sublattice.ts`): Runs exact `@arcward/rng` xxHash32 avalanche (`$hash2`), fills `tie[]`, evaluates smoothstep `subRouteNoise` + `512 m` grid salt across active rows overlapping `[-halfWidthM, +halfWidthM]`, updates `ground[]`, and marks `CELL_SEA` (`ground <= SEA_LEVEL_M`).
2. **`floodSubLattice`** (`sublattice.ts`): Replaces JS `SubHeap` Priority-Flood object/array churn with linear-memory binary min-heap operations (`heapKeys` / `heapIds` / `tie`), static `DOWN_DI/DOWN_DJ` offsets at bytes `[0..16)`, parent-lake tracking, and closed-basin seed expansion.
3. **`propagateLevelsAndFlow`** (`sublattice.ts`): Performs exact `f32.demote_f64` clamping and reverse-topological monotonicity + 4-array upstream drainage accumulation (`q`, `qExt`, `qPerennial`, `area`).
4. **`buildCarveBucketsAndLakeNear`** (`carve.ts`): Computes the `2x2` `lakeNear` stencil and constructs 1-cell-halo CSR spatial segment buckets (`bucketStart`, `bucketItems`) in a single linear-memory pass.

TypeScript fallback entrypoints (`buildSubLatticeTs`, `prepareSubLatticeTs`) and `setWaterFineWasmFallbackForTest` preserve deterministic parity when runtime Wasm compilation is disabled.

## Files Changed

- `packages/worldgen/src/water/fine/wasm/fine-kernel.wat`
- `packages/worldgen/src/water/fine/wasm/fine-kernel.wasm` (**3,631 bytes <= 4,096 B**)
- `packages/worldgen/src/water/fine/wasm/build.ts`
- `packages/worldgen/src/water/fine/wasm/bytes.ts`
- `packages/worldgen/src/water/fine/wasm/index.ts`
- `packages/worldgen/src/water/fine/wasm/wasm.test.ts`
- `packages/worldgen/src/water/fine/sublattice.ts`
- `packages/worldgen/src/water/fine/carve.ts` (`prepareSubLattice` + `prepareSubLatticeTs`)
- `docs/log/2026-12-09-perf-worldgen-water-fine-wasm.md`

## Verification & Measurements

Run on clean tree after final edit (`0` edits to `water/carve/**`, `water/network/**`, `water/wasm/**`, `packages/core`, `pnpm-lock.yaml`, `package.json`, `packages/worldgen/src/index.ts`, or `golden/**`; `0` raw `performance.now()` in `*.test.ts`):

- **WASM build & size guard:** `node packages/worldgen/src/water/fine/wasm/build.ts --check` -> **3,631 bytes (<= 4,096 B)**, `wasm check passed`.
- **Lint (`water/fine/`):** `pnpm biome check --write packages/worldgen/src/water/fine/` -> `Checked 8 files` (`0` fixes/warnings).
- **`src/water/fine/` tests (`2/2` files, `22/22` tests PASS, `1.90s`):**
  - `wasm.test.ts` (`3/3` PASS): zero external imports verified via `WebAssembly.Module.imports`, bit-identical parity across `orbital`, `tuned`, `great`, seam-crossing (`s = 0`) cells, and `workerd` TS fallback; Rule-9 `measureBudget` (`16` tuned coarse cells): **`0.1166 ms/cell` WASM vs `0.4765 ms/cell` TS (`4.08x` speedup, runner `1.00`)**.
  - `fine.test.ts` (`19/19` PASS): `orbital` `0.10 -> 0.06 ms/leaf`, `tuned` `0.28 -> 0.12 ms/leaf`, `great` `0.51 -> 0.19 ms/leaf`; cold L12 tile `orbital=12.00 ms`, `tuned=21.00 ms`, `great=8.00 ms` (`vs 18.00 / 27.00 / 13.00 ms`).
- **Full `@arcward/worldgen` Node suite:** **`51 passed | 1 skipped (52)`, `277 passed | 1 skipped (278)` in `14.91s`** (`overview/picture.test.ts` pre-existing skip; all golden fingerprints pass; concurrent `wasm.test.ts` `4.08x` speedup).
- **Repo checks & workspace builds:**
  - `node tools/check/src/cli.ts` -> PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`).
  - `pnpm turbo run typecheck lint --affected` -> `8/8` PASS (`@arcward/audio`, `@arcward/sim`, `@arcward/worldgen`, `@arcward/web`).
  - `pnpm --filter @arcward/web build` -> PASS (`661 modules transformed`, built in `676ms`).
