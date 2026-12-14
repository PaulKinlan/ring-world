# 2026-12-14 — Optimize `render_topo_card` and `sample_local_grid` Worker CPU time (`#6137`)

- **Issue:** `#6137` (`Closes #6137`)
- **Contributor:** `[antigravity gemini-flash-next (render-trees)]`
- **Branch:** `antigravity/perf-6137-mcp-topo-grid-perf`

## Root Cause

Profiling `apps/collector/src/mcp/mcp-worldgen.bench.ts` (`workerd` pure-TS mode with dynamic `WebAssembly.Module` blocked) showed two MCP tools above target Worker CPU headroom (`5.07 ms` and `7.31 ms` p50 on baseline `ca831b73f`):
- `sample_local_grid` and `render_topo_card` (`topdown`) both called `@arcward/sim`'s `sampleLocalGrid(..., { size: 17, water: null })`, executing Pass 1 (`ground.heightAt` x 289) followed by Pass 2 (`materialAt` x 289 = `groundAndWaterAt` + 4 x 1 m slope `heightAt`, totaling 1,735 pure-TS `evalBaseHeightNormalised` + `carvePoint` evaluations even when cells are underwater `h <= ctx.waterLevelM` or in slope-invariant `rock` bands).
- Row-major iteration across `17x17` grids (`512 m` at `stepM = 32` or `1,200 m` at `stepM = 75`) thrashed `worldgen`'s `4x4` `64 m` `PointBlockCache` (`createPointBlockCache`) between rows and between Pass 1 and Pass 2 (`gatherFineCarves` / `gatherRegion` repeats), while wrapping every cell through object-allocating `RingPos` copies.
- `render_topo_card` (`topdown`) invoked `observeSurroundings` only for `pose` (discarding its `radar` scan when `view === 'topdown'`) and serialized ~`52–58 KB` SVGs composed of 289 individual `rgb(...)` `<rect>` tags plus up to ~578 individual `<line>` contour elements (repeated in both `structuredContent.svg` and `content[0].text`), adding unnecessary string allocation and JSON serialization time.

## Changes

- **`apps/collector/src/mcp/local-grid.ts`:**
  - Added pure-TS `sampleLocalGridFast` preserving exact `sampleLocalGrid(..., { water: null })` bit parity while keeping degenerate/non-null-`water` fallback delegation to `@arcward/sim`.
  - Grouped in-bounds grid cells in linear `O(total)` time via a non-escaping open-addressed `(ts0, floor(u / 64))` hash chain (clearing only touched slots) so `ground.heightAt`, cached `createWater(ctx).waterAt` checks, and 1 m material slopes execute consecutively while each `64 m` block remains hot in `PointBlockCache`.
  - Eliminated redundant center `groundAndWaterAt` re-evaluations and unnecessary 4-point 1 m slope probes on canonical `'ring-v1'` when `h <= ctx.waterLevelM` (`'W'`), inland `waterAt` reports `depthM > 0` (`'W'`), `h >= 700` below snowline (`'R'`), or `|dh/ds|` already guarantees `'R'`, plus pre-hoisted `resolveAgentOptionBBandPairs(ring)` and allocation-free inline `wrapCoords` across module-level typed scratch arrays.
- **`apps/collector/src/mcp/topo-card.ts` & `apps/collector/src/mcp/tools.ts`:**
  - Switched `sample_local_grid` and `renderTopoCard` (`topdown`) to `sampleLocalGridFast`.
  - Skipped unused `observeSurroundings` (`radar`) in `tools.ts` when `view === 'topdown'`, deriving matching `altM`, `aglM`, and `yawDeg` directly from `world` + `grid.originHeightM` (retaining `opts.pose` support for direct callers).
  - Replaced per-cell `rgb(...)` `<rect>` strings and individual `<line>` elements in `renderTopDownSvg` with a 371-entry `#rrggbb` hex `FILL_LUT`, precomputed col/row/run-width strings, coalesced horizontal runs bucketed per color into `<path fill="#..." d="..."/>`, and a single merged 15 m contour `<path>`.
  - Precomputed `HORIZON_SAMPLES = 37` `cos`/`sin`/x tables and inline coordinate wrapping in `renderHorizonSvg`.
- **`apps/collector/src/mcp/local-grid.test.ts`:**
  - Added bit-exact `sampleLocalGridFast` vs `sampleLocalGrid` parity tests across `amber-hollow` ocean/coast/seam/rim, `island-three-banded` (`oneill-banded-v1` Option B skylight windows), `archipelago-cays`, rotated yaws, sizes/steps, non-null `water`, and degenerate fallback, plus `renderTopoCard` (`topdown` with/without `pose`, compact SVG `<path>`, and `horizon`) tests.

## Measurements

### Benchmark (`pnpm --filter @arcward/tool-bench run bench:logic -- --filter mcp-worldgen`)

| Metric (`pure-ts` `workerd` mode) | Baseline (`ca831b73f`) | After (`1c214600a` + `#6137`) | Delta |
| --- | --- | --- | --- |
| `render_topo_card` (`p50`) | `7.31 ms` | `3.14 ms` | `-57.0%` (`2.33x`) |
| `render_topo_card` (`p95`) | `8.05 ms` | `4.55 ms` | `-43.5%` |
| `render_topo_card` (`IQR`) | `[7212.9, 7380.9] us` | `[3072.7, 3240.1] us` | — |
| `render_topo_card` rate | `137/s` | `313/s` | `2.28x` |
| `sample_local_grid` (`p50`) | `5.07 ms` | `2.25 ms` | `-55.6%` (`2.25x`) |
| `sample_local_grid` (`p95`) | `5.34 ms` | `2.78 ms` | `-47.9%` |
| `sample_local_grid` (`IQR`) | `[5002.8, 5140.8] us` | `[2196.9, 2309.4] us` | — |
| `sample_local_grid` rate | `197/s` | `441/s` | `2.24x` |

### Parity, SVG Payload & Biome Breakdown

- Parity check across 293 grids (`amber-hollow`, `island-three-banded`, `archipelago-cays` covering ocean, coastline, hills, rim OOB, Option B windows, seam wraps, and rotated yaws): `0` mismatches against `@arcward/sim`'s `sampleLocalGrid`.
- Topdown SVG byte size (`widthPx = 240`): `amber-hollow` ocean `52,375 B -> 10,471 B` (`5.0x` smaller); `amber-hollow` coastline `57,965 B -> 8,695 B` (`6.7x` smaller); `island-three-banded` `30,682 B -> 5,657 B` (`5.4x` smaller).
- `@arcward/collector` `biome check` (`0` warnings), `typecheck` (`0` errors), and `test:node` (`81/81` test files, `572/572` tests incl. `local-grid.test.ts` `3/3` and `workerd` `worker.test.ts` `36/36`): passed in `29.09 s`.
