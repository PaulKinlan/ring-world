# 2026-12-09 — Fix `@arcward/worldgen` `ecology/{codec,food-web,layout}` & `water/fine/{carve,sublattice}` guards

**Agent:** Antigravity (`gemini-4-neon`, swarm `bank-lip`)  
**Branch:** `antigravity/fix-worldgen-ecology-water-fine-guards`

## What changed
- `packages/worldgen/src/ecology/layout.ts`:
  - Guarded explicit `null` `opts` in `computeEcologyLayout()`.
- `packages/worldgen/src/ecology/food-web.ts`:
  - Guarded nullish `tree`/`tree.species` (`RangeError`) and explicit `null` `opts` in `buildFoodWeb()`.
  - Skipped nullish holes in `tree.species` and validated `Object.hasOwn(ECOLOGY_ROLE_ID, sp.role)` and `Object.hasOwn(HABITAT_ID, sp.habitat)` (closing prototype-key lookups like `'constructor'`/`'toString'` and silent `Uint8Array` coercion), plus guarded missing `sp.climateAffinity`, non-string `sp.id`, and non-integer `sp.lineageIndex`.
- `packages/worldgen/src/ecology/codec.ts`:
  - Guarded non-string values in `fnvMixStr()`.
  - Validated `grid`, `layout`, `season`, `foodWeb`, `species`, and `links` in `computeEcologyConfigHash()`.
  - Validated `grid`, `layout` dimensions, `bigint` `configHash`, safe-integer payload byte length, and `current`/`damageQ16` buffer lengths in `encodeEcologyState()` (preventing silent zero writes on truncated buffers).
  - Validated `target`, `target.layout`, `bigint` `target.configHash`, detached `bytes.buffer`, and `target.current`/`target.damageQ16` buffer lengths in `decodeEcologyStateInto()` before mutating `target`.
- `packages/worldgen/src/water/fine/sublattice.ts`:
  - Fixed `subDivForCellM(NaN | Infinity | <= 0)` returning `16` (`MAX_SUB_DIV`) -> now returns `1`, and prevented infinite loops in `fineLeafCellM()` / `fineNestingDepth()` when `cellM` is non-finite or `subDiv <= 1`.
  - Fixed `fineSubLatticeAt()` overflowing `ts0 * TILE_BASE_M + s` to `Infinity -> NaN` on extreme finite `ts0` (e.g. `1e307`) by wrapping `ts0` modulo `ctx.tilesAround0` on the large-coordinate path while keeping the exact fast path for normal coordinates.
  - Fixed `resolveCoarseCell()` overflowing on extreme finite `sw` (`1e308`) by wrapping `sw` via `floorMod(sw, C)` first.
  - Guarded `needsFineLattice`, `networkAsGrid`, `internalCrossing`, `cellCrossings`, `buildSubLattice`, `cachedRootGrid`, `cachedSubLattice`, `interiorRimU`, `cellIndexAt`, `fineSubLatticeAt`, and `clearFineLatticeCache` against nullish/degenerate inputs and non-decreasing refinement loops.
- `packages/worldgen/src/water/fine/carve.ts`:
  - Fixed `fineBlockEdgeM()` infinite loop on non-finite `cellM` and added `RingContext` validation.
  - Fixed missing upper-bound (`x.cell >= n`) and integer checks on `sub.crossings` in both the level-cap and inflow-segment loops of `prepareSubLatticeImpl()`.
  - Guarded `valleyRadius()`, `clampCrossingEndpoint()`, `push()` (using deterministic `dhypot` and finiteness checks), TS bucket `cellRange()`, `fineCarveBlockAt()` loop termination, `gatherFineCarves()` nullish `out`/`gridOut.blocks`, and `clearFineCarveCache()`.
- `packages/worldgen/src/ecology/ecology.test.ts` & `packages/worldgen/src/water/fine/fine.test.ts`:
  - Added TDD regression tests covering all of the above.

## Verification
- TDD: before patching, both new tests failed (`computeEcologyLayout(..., null)` threw `TypeError`; `subDivForCellM(NaN)` returned `16` instead of `1`).
- After patching:
  - `@arcward/worldgen` Node Vitest (`ecology.test.ts`, `ecology/wasm.test.ts`, `water/fine/fine.test.ts`, `water/fine/wasm/wasm.test.ts`, `terrain/golden.test.ts`): **5/5 files, 43/43 tests PASS** (`4.29 s`; all terrain goldens & ecology/water-fine WASM parity 100% bit-exact; `ecology full-ring = 33.6 ms` vs `200 ms`, `water/fine leaf = 0.07–0.23 ms` vs `50 ms`, `L12 tile warm = 0.56–1.13 ms` vs `4 ms`).
  - `@arcward/worldgen` `tsc --noEmit`: PASS
  - `biome check packages/worldgen/src/ecology/ packages/worldgen/src/water/fine/`: PASS (`19` files, `0` issues)
  - `node tools/check/src/cli.ts`: PASS
