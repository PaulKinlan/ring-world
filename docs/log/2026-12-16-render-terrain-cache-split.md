# 2026-12-16: Render Terrain Cache Split (`#6945`)

- **Task:** `#6945` (`Refs #5374`) — modularize `packages/render/src/terrain/cache.ts` (`1,788` LOC) into cohesive submodules and remove it from `tools/check/src/ratchets/god-files-allowlist.json`.

## Module Decomposition

Split `packages/render/src/terrain/cache.ts` into 5 strictly acyclic modules, every file under `544` LOC, while preserving all 20 named exports, `TileLayerPool` / `UploadBudget` / `GpuTileCache` members, and zero-allocation typed-array scratch invariants:

| File | LOC | Responsibility |
| --- | --- | --- |
| `packages/render/src/terrain/cache-shared.ts` | 254 | Layer specialization flag bits, byte-size constants, IEEE-754 binary16 & sqrt-indexed sRGB helpers, `TerrainQualityConfig`, `qualityTerrainConfig`, and `UploadBudget` |
| `packages/render/src/terrain/cache-bake.ts` | 294 | CPU+WASM slope derivation (`syncSoftenedLayerSlopes`) and tile baking (`bakeTerrainLayer`) |
| `packages/render/src/terrain/cache-pool.ts` | 339 | `TileSlot` interface and `TileLayerPool` O(1) LRU cache + bounded `[minH, maxH]` / curvature history |
| `packages/render/src/terrain/cache.ts` | 457 | `GpuTileCache` WebGPU 2d-array texture ownership, deferred retirement queue, and backward-compatible public re-exports |
| `packages/render/src/terrain/cache-coast.ts` | 543 | Allocation-free dry material `[1, 2, 1]` feathering, BFS coastal dilation, boundary fallback, and sRGB RGBA8 packing |

- **Allowlist delta:** Removed `"packages/render/src/terrain/cache.ts": 1788` from `tools/check/src/ratchets/god-files-allowlist.json` (`-1,788` cap LOC).
- **WASM / Node parity:** `cache-wasm.test.ts` (`6/6`), `cache.test.ts` (`19/19`, mixed coastal bake `0.052 ms`), and downstream `terrain-clipmap` + `shadows` Node suites (`27/27` files, `253/253` tests) all pass.
