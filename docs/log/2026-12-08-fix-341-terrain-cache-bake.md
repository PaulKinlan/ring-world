# 2026-12-08 — Fix #341 (Part 2): Terrain CPU frame time (`small-ring-arch` < 3.0 ms budget)

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Issue:** `#341` (`perf(render): post-#299 render.frame CPU (3.48 ms on small-ring-arch) and gpu.sky (1.58 ms on orbital-sunset-pan) exceed budgets`)
- **Branch:** `antigravity/fix-341-terrain-cache-bake` (follows Part 1 `gpu.sky` PR #439 `e6466a68`)

## Root Causes Found

Profiling `small-ring-arch` (`high`, `1920x1080`, Apple Metal 3) inside `TerrainPass.encode` isolated three compounding CPU bottlenecks that pushed `render.frame` CPU to `p50 1.55 ms / p95 4.94 ms / p99 7.08 ms / max 7.85 ms` on `origin/main` (`cbe99f785070`, budget `3.0 ms`):

1. **Eviction-cull thrashing loop (~94% wasted tile uploads & 98% wasted evictions):**
   - `small-ring-arch` looks steeply upward along the ring arch (`pitch = 0.20 -> 0.95 rad`), placing ~250 ground tiles inside the horizontal frustum wedge (planes 5–7) but below the bottom 3D frustum plane (plane 3).
   - Previously, `TerrainPass.#lookupTileHeightBounds` queried `TileLayerPool.get()` (resident GPU layers only). When an off-screen tile was evicted from the 256-slot GPU cache, its `[minH, maxH]` bounds were forgotten (`null`), causing `selectTilesInto` to skip 3D height planes, re-select it, re-generate it in worldgen workers, re-bake it, and re-upload it—only for it to be culled on the next frame and evicted ~50 frames later.
   - Across a 10 s run (`897` frames) on only `483` unique tiles, this drove **`6,885` tile bakes/uploads** and **`6,629` evictions**.
2. **Per-tile `bakeTerrainLayer` cost (`packages/render/src/terrain/cache.ts`):**
   - Software IEEE-754 `floatToHalf` bit-twiddling (`8,450` calls/tile), `12,675` `Math.pow` calls/tile for linear-to-sRGB encoding, full-grid 5-pass coastal dilation (`21,125` texel evaluations + helper calls), full-grid `4,225`-texel boundary fallback scan, and full-grid 4-pass separable dry-material blending even on localized transitions.
3. **Per-frame `selectTilesInto` allocation and search cost (`packages/render/src/terrain/select.ts` + `pass.ts`):**
   - When `selectedTiles` exceeded the 256-layer cap (PR #418), `selectTilesInto` ran 8–9 full quadtree traversals per frame without early abort.
   - Every node tested allocated `[x, z]` arrays (`cylinderXZ`), created a closure per `tileIntersectsFrustum` call, computed duplicate `Math.sin` calls for `minH`/`maxH`, and allocated `tileKeyString` strings inside `#lookupTileHeightBounds` up to 13 levels per node (`render.tSelect` `p95 2.46 ms`, `max 5.00 ms`).

## Changes Made

- **`packages/render/src/terrain/cache.ts`:**
  - Added a bounded 4,096-entry zero-allocation-on-lookup known-height-bounds index (`getKnownHeightBounds` / `getKnownHeightBoundsByCoords`, keyed by integer `level -> tu -> ts`) to `TileLayerPool`, preserving `[minH, maxH]` across GPU layer eviction while never dropping currently resident tiles and resetting cleanly on `clear()` or ring change.
  - Accelerated `bakeTerrainLayer`: cached hardware `Float16Array` view with finite `±65504` clamping (keeping software `floatToHalf` fallback), 8,193-entry sqrt-indexed sRGB LUT (`SRGB_SQRT_LUT`, `< 0.02` LSB error), tight dirty-bounding-box + sliding-register `blendMixedDryMaterials` (bit-exact identity outside radius-4 of dry-to-dry transitions), BFS-frontier coastal dilation (`_frontierA/_frontierB/_newlyFilled/_queuedStamp`), edge-only 4-corner + 252-texel `applyBoundaryCoastalFallback` (still skipped when `preserveSeabed = true`), and native `Uint32Array.fill` / 32-bit writes for uniform/water texels.
- **`packages/render/src/terrain/pass.ts`:**
  - Switched `#lookupTileHeightBounds` to `cache.pool.getKnownHeightBoundsByCoords(curLevel, curTs, curTu, ringKey, this.#boundsScratch)` (retaining bounds after GPU eviction with zero string allocations per quadtree node).
- **`packages/render/src/terrain/select.ts`:**
  - Eliminated per-tile closure and `[x, z]` tuple allocations in `tileIntersectsFrustum` using a preallocated 6-element `Float64Array`, sharing `Math.sin(theta)` / `Math.sin(0.5 * theta)` across `minH` and `maxH`.
  - Added `probeOnly` + `abortOnCap` early exit during `maxTiles` binary-search probes so overflowing probes stop immediately at `cap + 1` without writing `scratch.tiles` or visiting the rest of the quadtree.
- **`packages/render/src/terrain/cache.test.ts`:**
  - Added regression tests covering `TileLayerPool` retained bounds across eviction, `clear()`, ring switching, and >4,096-allocation resident preservation; `bakeTerrainLayer` finite half-float clamping, dry-patch blending, 4-corner fallback symmetry, and a 10×-budget timing sanity test (`AGENTS.md` rule 9).

## Measurements (Real Apple Metal 3, `1920x1080`, `high`)

Benchmarked via `tools/bench` headless Chrome for Testing (`Chrome 159.0.8154.6`, `apple · metal-3`, `1920x1080`):

### `small-ring-arch` Before vs After (`budget: render.frame p95 <= 3.0 ms`)

| Configuration | `render.frame` p50 | `render.frame` p95 | `render.frame` p99 | `render.frame` max | Tile uploads / evictions (10s) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Baseline `origin/main` (`cbe99f785070`, 10s) | `1.55 ms` | **`4.94 ms`** (OVER) | `7.08 ms` | `7.85 ms` | `~6,885 / ~6,629` |
| After `cache.ts` bake opt only (10s) | `0.86 ms` | `4.13 ms` (OVER) | `5.62 ms` | `7.45 ms` | `3,525–6,885 / 6,629` |
| **Final (`cache` + retained bounds + `select`, 10s)** | **`0.29 ms`** (-81%) | **`2.59 ms`** (-48%, **PASS**) | **`4.01 ms`** | `7.72 ms` | **`409 / 153`** (-94% / -98%) |
| **Final (`small-ring-arch` full 30s, 1,920 frames)** | **`0.25 ms`** | **`2.54 ms`** (**PASS**) | **`4.11 ms`** | `7.28 ms` | `render.interval p95 = 17.83 ms` (**PASS**) |

### All 4 M1 Integration Scenes (10s, `1920x1080`, `high`, Apple Metal 3)

| Scene | `render.frame` p50 | `render.frame` p95 | `render.interval` p95 | `gpu.terrain` p95 | Status (`<= 3.0 ms`) |
| --- | ---: | ---: | ---: | ---: | --- |
| `great-dusk-climb` | `0.29 ms` | **`1.58 ms`** | `16.67 ms` | `2.41 ms` | **PASS** |
| `great-noon-walk` | `0.94 ms` | **`1.63 ms`** | `17.83 ms` | `3.13 ms` | **PASS** |
| `orbital-sunset-pan` | `0.99 ms` | **`1.83 ms`** | `17.83 ms` | `2.20 ms` | **PASS** |
| `small-ring-arch` | `0.29 ms` | **`2.59 ms`** | `17.83 ms` | `1.73 ms` | **PASS** |

## Verification

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`)
- `typecheck` & `lint` (`@arcward/render`, `@arcward/web`, `@arcward/tool-bench`): 0 errors, 0 warnings (`138 + 75 + 41` files)
- `@arcward/render` tests (Node + Chromium WebGPU): `41/41` files, `193/193` tests passed (`atmos-seam-128x72.json` `0.00%` diff, `atmo-hifi-seam-128x72.json` `0.00%` diff, `terrain golden` passed, `TerrainPass` fly path `zero cracks or holes`, `10 mixed coastal tile bakes` `3.67–6.51 ms` vs `30 ms` 10× test threshold)
- `@arcward/tool-bench` tests (incl. 4 visual regression views): `6/6` files, `25/25` tests passed
- `@arcward/web` tests: passed
