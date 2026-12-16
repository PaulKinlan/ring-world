# Session log: batch carved terrain queries & collector MCP wiring (#6935)

- **Date:** 2026-12-16
- **Issue:** #6935 (Refs #5376)
- **Branch:** `antigravity/worldgen-collector-batch-6935`

## Summary

1. Added `packages/worldgen/src/terrain/batch.ts` (`225` LOC `<= 600` LOC) exporting:
   - `heightsBatchInto(ctx, ts0s, ss, us, count, out)`
   - `groundAndWaterBatchInto(ctx, ts0s, ss, us, count, outHeights, outWaterKind?, outWaterSurfaceM?, outWaterFlowS?, outWaterFlowU?)`
   Both share a single chunked implementation aligned to `SCALAR_BATCH_CHUNK_SIZE` (`1,024`) using fixed module-level `Float64Array` scratch buffers (`0` per-call heap allocations), matching scalar `heightAt` and `groundAndWaterAt` bit-for-bit (`Object.is` `0`-ULP) across `ring-v1` (WASM & pure-TS fallback), `ring-v2`, custom generators (`custom.heightAt` / `custom.waterAt` / Option B foundation check), river/lake/sea carving, wrap seams, non-finite / out-of-range coordinates, and invalid-context `RangeError` guards.
2. Re-exported `heightsBatchInto` and `groundAndWaterBatchInto` from `packages/worldgen/src/terrain/public.ts` (`19` LOC) and verified `packages/worldgen/src/index.ts` public exports are clean. Kept `packages/worldgen/src/terrain/layers.ts` unchanged at `596` LOC (`<= 600` LOC).
3. Added `packages/worldgen/src/terrain/batch.test.ts` verifying `0`-ULP `Object.is` parity across `0, 1, 17, 111, 289, 1025` elements (`ring-v1`, `ring-v2`, `island-three-banded`, `topopolis`, inland rivers, seams, non-finite inputs, `setForceTerrainScalarTsFallback(true)`, and invalid `RingContext`).
4. Wired collector MCP callers cleanly within the `600`-LOC ceiling:
   - `apps/collector/src/mcp/topo-card.ts` (`597` LOC): batches all `37 x 3 = 111` horizon probes into `heightsBatchInto`.
   - `apps/collector/src/mcp/local-grid.ts` (`596` LOC): packs `17 x 17` (`288` off-center) in-bounds grouped cells on the single-pass `ring-v1` path into a single `groundAndWaterBatchInto` call while preserving block-group locality and `sampleLocalGrid` bit-exact parity.
5. Added the MCP terrain batch benchmark test (`sampleLocalGridFast` 17x17 ocean & river valley + `renderTopoCard` 111-pt horizon) to `apps/collector/src/edge-router.bench.ts`.

## Benchmark measurements (`apps/collector/src/edge-router.bench.ts`)

Measured on `origin/main` scalar baseline vs. batched `HEAD` in Vitest bench (`{ time: 250 }`):

### WASM-enabled Node
| Benchmark | Before (scalar) | After (batch) | Speedup |
| --- | --- | --- | --- |
| `MCP sampleLocalGridFast (17x17, ocean)` | `p50=0.623ms` (`1,600 ops/s`) | `p50=0.483ms` (`2,071 ops/s`) | `1.29x` |
| `MCP sampleLocalGridFast (17x17, river valley)` | `p50=1.692ms` (`592 ops/s`) | `p50=1.744ms` (`572 ops/s`) | `0.97x` (carving-bound) |
| `MCP renderTopoCard(horizon, 111-pt)` | `p50=0.361ms` (`2,757 ops/s`) | `p50=0.315ms` (`3,149 ops/s`) | `1.14x` |

### Pure-TS fallback (`WebAssembly.validate = () => false`, `workerd`-equivalent)
| Benchmark | Before (scalar) | After (batch) | Speedup |
| --- | --- | --- | --- |
| `MCP sampleLocalGridFast (17x17, ocean)` | `p50=2.524ms` (`396 ops/s`) | `p50=2.256ms` (`442 ops/s`) | `1.12x` |
| `MCP sampleLocalGridFast (17x17, river valley)` | `p50=5.872ms` (`169 ops/s`) | `p50=6.027ms` (`166 ops/s`) | `0.97x` (carving-bound) |
| `MCP renderTopoCard(horizon, 111-pt)` | `p50=0.977ms` (`1,026 ops/s`) | `p50=0.881ms` (`1,138 ops/s`) | `1.11x` |

Full `apps/collector/src/edge-router.bench.ts`: `5/5` tests passed (`11.34 s`).
