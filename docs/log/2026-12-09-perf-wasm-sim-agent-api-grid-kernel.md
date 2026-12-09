# `sim/agent-api` Zero-Import WAT/WASM Grid, Frontier & Autopilot Kernel (`Refs #736`)

**Agent:** `[antigravity hydrogen-l-tf-high]` (`light`)
**Branch:** `antigravity/perf-wasm-sim-agent-api-grid-kernel`

---

## Summary of Changes

Implemented a self-contained, zero-import hand-written WAT/WASM kernel (`packages/sim/src/agent-api/wasm/agent-grid-kernel.wat` -> `agent-grid-kernel.wasm`, **`4,095 B` `<= 4,096 B`**) with `B64_LUT` `atob`-free decoding, static `2`-page (`131,072 B`) linear memory (`0` `memory.grow`), and automatic pure-TS fallback in `packages/sim/src/agent-api/wasm/runtime.ts`, wired seamlessly into `packages/sim/src/agent-api/grid.ts` and `packages/sim/src/agent-api/autopilot.ts` (zero edits to `index.ts`, `public.ts`, `observe.ts`, `packages/core`, lockfile, or workflows).

### Owned Files
- `packages/sim/src/agent-api/wasm/agent-grid-kernel.wat`
- `packages/sim/src/agent-api/wasm/agent-grid-kernel.wasm` (`4,095 B`, `WebAssembly.Module.imports(mod).length === 0`)
- `packages/sim/src/agent-api/wasm/build.ts` (`--check` verified)
- `packages/sim/src/agent-api/wasm/bytes.ts`
- `packages/sim/src/agent-api/wasm/runtime.ts`
- `packages/sim/src/agent-api/wasm/wasm.test.ts`
- `packages/sim/src/agent-api/grid.ts`
- `packages/sim/src/agent-api/autopilot.ts`
- `docs/log/2026-12-09-perf-wasm-sim-agent-api-grid-kernel.md`

---

## Kernel Design (`agent-grid-kernel.wat`)

Static linear memory (`2` pages = `131,072 B`, `MAX_CELLS = 1,280`, supporting up to `33×33 = 1,089` grids in one dispatch and multi-batch chunking for `> 1,280` overlays/waypoints):

1. **`prepareGridCoords`**: Rotates `(r, c)` by `(cy, sy)`, performs rim bounds checks (`|u| <= maxU`), and wraps `(ts0, s, u)` around ring circumference `C` via exact `@arcward/core` `wrapPos`/`normalisePos` into `CELL_TS0`/`CELL_S`/`CELL_U`/`CELL_IN_BOUNDS` in one pass (eliminating `578`–`2,178` redundant JS coordinate/wrap computations per grid).
2. **`evaluateGridCells`**: Computes `elevDeltaDm` (exact JS round-half-up clamped to `[-32767, 32767]`, `-0 -> +0`), central-difference `slopeTan` across in-bounds neighbors, `walkable`, slope/water fallback surface codes (`'B'`, `'W'`, `'R'`, `'G'`), and spatial observation hazard statistics (`walkableCount`, `blockedCount`, `waterCount`, `steepCount`, `outOfBoundsCount`, `minElevDm`, `maxElevDm`, `meanElevDm`, `maxSlopeTan`, `meanSlopeTan`).
3. **`projectOverlaysBatch`**: Batches `deltaPosS` + yaw projection -> quantized grid `(row, col)` (returning `-1` for out-of-bounds or non-finite coordinates).
4. **`scoreFrontierBatch`**: Batches geodesic `deltaPosS`, `safeDist2D`, octant + $\pi/6$-split degree-21 `atan2`, `wrapAngle`, heading alignment, distance affinity, elevation gain, and slope/water hazard penalties across candidate frontiers/waypoints, tracking `bestIdx`, `bestScore`, and `meanScore`.
5. **`computeBearingTarget`, `evalAutopilotPose`, `evalAutopilotSteer`**: Pure-`f64` Cody-Waite 3-word $\pi/2$ `sin`/`cos`, `atan2`, `wrapAngle`, and multi-stage recovery steering math for `autopilot.ts`.

---

## Measured Budgets & Verification

Measured via `@arcward/perfkit` `measureBudget` (`packages/sim/src/agent-api/wasm/wasm.test.ts` & `agent-api.test.ts`):
- **`33×33` (`1,089`-cell) grid `prepareGridCoords + evaluateGridCells`:** WASM **`11.2 us/call`** vs pure-TS fallback **`68.3 us/call`** (**`6.1x` faster**, real budget `150 us`, Rule-9 `10x` CI cap `1,500 us`).
- **`1,024`-waypoint `scoreFrontierBatch` (including JS SoA packing):** WASM **`21.4 us/call`** vs pure-TS fallback **`47.5 us/call`** (**`2.2x` faster**, real budget `250 us`, Rule-9 `10x` CI cap `2,500 us`).
- **`17×17` worldgen `sampleLocalGrid` (`agent-api.test.ts`, including 289 JS worldgen queries):** `1.251 ms/call` baseline -> **`1.130 ms/call`** (real budget `5 ms`, Rule-9 `10x` CI cap `50 ms`).

Differential parity & safety verified across open rings (`small`, `orbital`, `great`, `bishop`, `tuned`), O'Neill cylinders (`islandThree`, `islandThreeBanded`), `s = 0` wrap seams, empty/zero inputs, steep cliffs, flooded cells, rim bounds, `NaN`/`-0`, `> 1,280`-item batched scoring (`1,600` waypoints), `atob = undefined` decoding, and multi-tick `runAutopilotSimulation` physics:
- `node packages/sim/src/agent-api/wasm/build.ts --check`: **PASS** (`4,095 B <= 4,096 B`, `imports === 0`).
- `pnpm exec biome check packages/sim/src/agent-api/`: **PASS** (`10` files, `0` issues).
- `pnpm --filter @arcward/sim exec tsc --noEmit`: **PASS**.
- `pnpm --filter @arcward/sim exec vitest run --project node src/agent-api/`: **PASS** (`2/2` files, `14/14` tests).
- `node tools/check/src/cli.ts`: **PASS**.
- `pnpm --filter @arcward/web run build`: **PASS**.
