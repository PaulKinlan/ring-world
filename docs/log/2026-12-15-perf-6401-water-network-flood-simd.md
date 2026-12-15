# 2026-12-15: Accelerate `generateWaterNetworkForCarve` (`grid-kernel.wat`, `flood-kernel.wat`, `b.order` loops) — `#6401`

Author: `[antigravity render-terrain]`  
Issue: `#6401` (follow-up to `#5376`, `#736`, `#6131`)

## Summary

Profiled `generateWaterNetworkForCarve` stage-by-stage on `small#1052` (`nx=173, ny=173, n=29,929, order=6,983`) and accelerated the water-network kernels within `packages/worldgen/src/water/network/**` while keeping `0-ULP` bit-exact parity:

1. **Split `grid-kernel.wat` (`2,233 B <= 4,096 B`, 0 imports) out of `flood-kernel.wat`:**
   - Added `packages/worldgen/src/water/network/wasm/grid.ts` (`<= 600 LOC`) holding shared WASM loader/memory/base64 helpers and `grid-kernel.wasm` wrappers, re-exported cleanly from `flood.ts`.
   - `fillProvinceMask`: pre-sorts the 24 non-self `5x5` Voronoi neighbor sites closest-first from `selfIdx`, hoists `colX` (`nx` divides instead of `nx * ny`), clears `flags` via `memory.fill`, and checks `selfD2` in 2-lane `f64x2` SIMD with `i64x2.all_true` early reject (`0.276 ms -> 0.096 ms`, `2.88x`). Added `selfIdx` bounds guard in `grid.ts`.
   - `applyRouteNoise`: column-hoists `colIx0`, `colIx1`, and `colSx`, hashes all four interpolation corners in parallel via `i32x4` `$hash2Vec4`, and evaluates `toUnit` and X interpolation in `f64x2` SIMD (`0.205 ms -> 0.093 ms`, `2.20x`).
2. **Upgraded `flood-kernel.wat` (`2,979 B <= 4,096 B`, 0 imports):**
   - Inverted `visited` sentinel (`memory.fill 1` globally, `0` only on unvisited non-outlet non-sea `CELL_IN` cells) so both neighbor expansion and basin seed scans check `visited[k] === 0` in one byte load.
   - Precomputed signed neighbor offsets (`mem[16..48)`) and added a bounds-check-free interior loop in `$floodFromHeap`, sharing `$pushNbr` with the border path.
   - Switched heap operations to a `4`-ary (`d = 4`) hole-sifting min-heap with inline `ka != kb` fast paths (`$tieLess` only on exact elevation ties), fused 4-byte flags zero-skip + `i32x4` tie hashing + sea seeding, `inCount` early exit of closed-basin scans, monotonic `minInIdx..maxInIdx` cursor, and `pi = p - pj * nx` (`0.848 ms -> 0.516 ms` single-call cold, `1.64x`).
3. **Dense `b.order[0..orderLength)` iteration in `packages/worldgen/src/water/network/tree.ts` & `scratch.ts`:**
   - Moved `initBuildDischarge` into `scratch.ts` and switched both runoff initialization (`buildTreeImpl`) and channel classification (`finishTree`) to iterate `b.order[0..b.orderLength)` directly instead of scanning all `n` cells with `CELL_IN` branches.

Note: `fillWaterBaseGridWasm` (`baseGrid = 0.885 ms` on `small#1052`) lives in `packages/worldgen/src/water/wasm/` outside `#6401`'s file ownership and now accounts for ~45% of remaining cold `generateWaterNetworkForCarve` time.

## Measurements

### Cold Stage Breakdown (`small#1052`, `173x173`, `n=29,929`, `order=6,983`)

| Stage | Before (ms) | After (ms) | Delta |
| --- | --- | --- | --- |
| `fillProvinceMask` | `0.276` | `0.096` | `2.88x` |
| `applyRouteNoise` | `0.205` | `0.093` | `2.20x` |
| `solvePriorityFlood` | `0.848` | `0.516` | `1.64x` |
| `fillWaterBaseGridWasm` (outside scope) | `0.874` | `0.885` | unchanged |
| `total genForCarve` (cold harness) | `2.437` | `1.948` | `-0.489 ms` |

### Benchmarks (`pnpm --filter @arcward/worldgen exec vitest bench --project 'node (bench)' src/water/water.bench.ts --run`)

- `waterNetwork(small)` WASM: **`1.2841 ms`** mean (`min 1.1152 ms`, `785.69 Hz`) vs pure-TS `10.9049 ms` (`8.49x`; down from `1.82 ms` baseline reported in `#6401`).
- `provinceCarve(cold)` WASM: **`1.6680 ms`** mean (`min 1.4156 ms`, `605.48 Hz`) vs pure-TS `7.1028 ms` (`4.26x`).

### Checks Run on Final Edit

- `pnpm exec biome check packages/worldgen/src/water/network/`: passed (`22` files checked, `0` errors/warnings).
- `node packages/worldgen/src/water/network/wasm/build.ts --check`: passed (`network-kernel.wasm=4084B`, `flood-kernel.wasm=2979B`, `grid-kernel.wasm=2233B`; limit `4096B` each).
- `pnpm --filter @arcward/worldgen exec tsc --noEmit`: passed.
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/water/`: `16` test files, `103` tests passed (`4.75s`), including `golden.test.ts` (`15/15` fingerprints across all 5 ring classes) and `flood.test.ts` TS-fallback `0-ULP` parity.
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`: queued next on commit before marking PR ready.
