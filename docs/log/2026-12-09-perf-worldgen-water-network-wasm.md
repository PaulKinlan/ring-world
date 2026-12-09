# Log: 2026-12-09 — `perf-worldgen-water-network-wasm` (`#1502`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`swarm-light`)
- **Issue:** `#1502` (`perf(worldgen/water-network,wasm): hand-written WAT/WASM province flow/lake kernel`)
- **Branch:** `antigravity/perf-1502-water-network-wasm`

## What Was Built

1. **Hand-written WAT/WASM Kernel (`packages/worldgen/src/water/network/wasm/`):**
   - `network-kernel.wat` / `network-kernel.wasm` (**`2,853 bytes <= 4,096 B`** synchronous main-thread compilation limit; **zero Wasm imports**; compiled and enforced via `build.ts` / `build.ts --check` + generated `bytes.ts`).
   - `index.ts`: synchronous `new WebAssembly.Module` compilation with graceful `try/catch` pure-TypeScript fallback (`workerd`-safe) and cached linear memory + reusable `LakeOutlineScratch` buffers.
   - Exported Wasm kernels:
     - `nearestCell`: exact 3x3 Voronoi grid cell lookup matching `@arcward/rng` `xxHash32` (`hash2`) and binary-fraction `siteX`/`siteY` offsets (`0.25 = 2^-2`, `0.5 / 1024 = 2^-11`) bit-for-bit.
     - `onlyPairNearest` and `neighboursOf`: 3x3 Gabriel border dominance test + 5x5 province neighbour enumeration & insertion sort inside Wasm.
     - `solveTerminalBasin`: closed-basin `terminalLakes` prefix-max binary search + difference-array feasibility sweep.
     - `filterFourConnected` and `scanLakeEdges`: zero-allocation 4-connected BFS pruning and bounds-safe CCW boundary edge scanning (`<= 2` outgoing edges per vertex flat array, eliminating `Map<number, number[]>` / closure allocations).
2. **Province & Lake Integration:**
   - `packages/worldgen/src/water/network/province.ts`: delegates `nearestCell`, `onlyPairNearest`, and `neighboursOf` to Wasm while retaining exported `nearestCellTs`, `onlyPairNearestTs`, and `neighboursOfTs` pure-TS reference paths.
   - `packages/worldgen/src/water/network/lakes.ts`: delegates `terminalLakes`, `keepFourConnected`, and `outline` edge scanning to Wasm with early return when `basins.length === 0`, while retaining exported `terminalLakesTs` and `finishLakesTs`.
3. **Parity & Budget Suite (`wasm.test.ts`):**
   - Verifies `.wasm` byte cap (`<= 4,096 B`) and `build.ts --check` bit reproducibility.
   - Verifies 0-ULP bit-for-bit parity across all 5 ring classes (`small`, `tuned`, `bishop`, `orbital`, `great`) for Voronoi/Gabriel border geometry and synthetic closed-basin / multi-lake / diagonal figure-8 saddle vertices for `terminalLakes` and `finishLakes`.

## Verification & Measurements

- `node packages/worldgen/src/water/network/wasm/build.ts --check`: `network-kernel.wasm: 2853 bytes (<= 4096)` PASS
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models`
- `pnpm -s turbo run typecheck lint --affected`: `Tasks: 6 successful, 6 total` (`@arcward/worldgen` `225/225`, `@arcward/web` `286/286`, `@arcward/sim` `167/167`)
- **Performance measurements (`@arcward/perfkit` `measureBudget`, `runnerFactor = 1.00`, `0` raw `performance.now()`, strict Rule-9 10x CI ceilings):**
  - `neighboursOf(96)` (great ring): **`0.107 ms`** WASM vs **`1.141 ms`** TS (**`10.64x`** speedup)
  - `finishLakes(128x128, 18)`: **`0.376 ms`** WASM vs **`0.643 ms`** TS (**`1.71x`** speedup)
- `pnpm --filter @arcward/worldgen exec vitest run src/water/network/wasm/wasm.test.ts`: **`1/1` (`4/4` tests) PASS** (`559ms`)
- `pnpm --filter @arcward/worldgen exec vitest run --project node`: **`51 passed | 1 skipped (52)`, `278 passed | 1 skipped (279)`** (`15.79s`; includes `golden.test.ts` and `network.test.ts`; `1` pre-existing skip in `src/overview/picture.test.ts`)
- `pnpm --filter @arcward/web build`: PASS (`646ms`)

## CI Fix

- Guarded `build.ts --check` in `packages/worldgen/src/water/network/wasm/wasm.test.ts` behind `hasWat2Wasm()` so Linux CI runners without `wat2wasm` still verify `.wasm` size (`<= 4,096 B`), `WebAssembly.validate`, and byte-for-byte parity against `WATER_NETWORK_KERNEL_WASM_B64`, while local/dev runs with `wat2wasm` also verify `.wat` rebuild reproducibility.
