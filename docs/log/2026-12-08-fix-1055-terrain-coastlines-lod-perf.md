# 2026-12-08: Fix 90-deg stair-stepped coastlines, zoom LOD popping/disappearing, and terrain GPU cost (#1055)

- **Agent:** `[antigravity gemini-4-neon]`
- **Issues:** Closes #1055, Refs #794, Refs #736
- **Branch:** `antigravity/fix-1055-terrain-realism`

## What I did

1. **Smooth anti-aliased sub-quad coastlines (`packages/render/src/terrain/{terrain.wgsl,cache.ts,pass.ts}`):**
   - Preserve true signed submerged seabed depths (`rawH <= waterLevelM ? min(rawH, sentinelM) : sentinelM`) on mixed coastal tiles in `bakeTerrainLayer` even in M1 flat-water mode (while keeping all-water tiles, elevated M1 water-tagged rivers/plunge pools like `cataract-300m`, and `setPreserveSeabed` toggle semantics unchanged).
   - Extended `resolveWaterSample` / `resolveWaterCorner` / `sampleHeight` / `sampleCoarseHeight` and `VOut.waterState` (`vec2 -> vec3`) to carry unclamped signed height `rawSignedH = rawH - waterLevel` alongside clamped geometry height (clamping parent `rawH >= waterLevel` when a dry child morphs into a water parent).
   - In `fs` and `fsPrepass`, blend smoothly across `1.8–3.5 km` (`farContourBlend = smoothstep(1800.0, 3500.0, distM)`) from close-up vertical clearance (`closeShoreWater`) to an `fwidth`-anti-aliased sub-quad `rawSignedH = 0` contour (`contourWater`), eliminating 90° Minecraft-square stair-stepped coastlines and rectangular islands across mid/high-altitude bays and beyond `WaterPass`.
2. **4× finer high-tier terrain mesh & zoom/LOD stability (`packages/render/src/terrain/{pass.ts,stream.ts,select.ts}`):**
   - Split `COARSE_MESH_MIN_LEVEL` into `COARSE_MESH_MIN_LEVEL_LOW = 3` (mobile/low tier) and `COARSE_MESH_MIN_LEVEL_HIGH = 9` (desktop high tier), keeping full `65×65` vertex resolution across levels `0..8` (up to `16 km` tiles) so narrow islands and ridgelines no longer vanish on odd grid vertices at `level >= 3`.
   - Kept resident immediate parent `L+1` tiles warm for morphing tiles in `stream.ts` (when `cache.capacity >= 128` with headroom) and raised `keepParentWarm` headroom in `pass.ts` (`size < capacity - 24`) so octave transitions stay morphed instead of snapping into tile-edge cliffs.
   - Added a skirt/morph safety height margin (`exactMargin = clamp(edgeM * 0.05, 32, 500)`) for exact tiles in `#lookupTileHeightBounds`, and sorted retained tiles closest-first when `selectTilesInto` hits a hard `cap` truncation instead of chopping one traversal quadrant.
3. **Zero-visual-diff terrain GPU optimizations (`packages/render/src/terrain/{terrain.wgsl,terrain-material.wgsl,pass.ts}`):**
   - Factored `computeTerrainVert` and added `@vertex fn vsPrepass` hoisting `prevClip = frame.prevViewProj * vec4(base.camRelPos, 1.0)` once per vertex (eliminating per-fragment 4×4 matrix multiplies in `fsPrepass`).
   - Skipped dead pre-`surfaceMat` normal rotation/normalization when `surfaceMat.flags.x > 0.0`, gated `ambientAt` on `distM < 240.0`, gated `shadowAt` on `ndotl > 0.0 && sunVis > 1e-5`, gated `suppressFrac` seabed fallback on `waterClearanceM < 12.0`, and gated `pow(ndoth, shininess)` on `ndoth > 1e-4`.
   - In `terrain-material.wgsl`, replaced constant-edge `surfaceSmooth` calls with native WGSL `smoothstep`, skipped zero-weight triplanar axes (`triWeights <= 0.004`) and redundant `nZ` mix at `triFactor >= 0.996`, and guarded strata computation on `surfaceMat.strata.x > 0.0 && surfaceMat.strata.y > 0.0`.
4. **Regression tests:** Added unit tests in `cache.test.ts`, `select.test.ts`, `stream.test.ts`, and `pass-lifecycle.test.ts`.

## Checks & Real Apple Metal 3 Measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/render` `typecheck` & `lint`: PASS (`349` files, `0` issues)
- `@arcward/render` Node Vitest (`src/terrain/`): **10/10 files, 72/72 tests PASS**
- `@arcward/render` Chromium WebGPU (`waterfalls/pass`, `terrain/pass`, `surfaces-wiring`, `water-glint`, `materials`, `ambient/wiring`, `shadows/lit-wiring`, `frame/hifi`): **8/8 files, 38/38 tests PASS** (`waterfalls golden: 0.14%`, `terrain golden: 8/9216 px`, `terrainPass CPU = 0.243 ms`)
- `pnpm bench --visual --hardware` (`1920×1080`, Apple Metal 3): **4/4 PASS**
  - `ref-first-light`: **0.09%** (`1829/2073600 px`, `mean Δ=0.18`)
  - `ref-from-the-ridge`: **0.78%** (`16261/2073600 px`, `mean Δ=0.55` — jagged square island coastlines replaced with smooth curved beaches & coves)
  - `ref-into-the-star`: **0.16%** (`3372/2073600 px`, `mean Δ=0.18`)
  - `ref-long-dusk`: **0.03%** (`655/2073600 px`, `mean Δ=0.02`)
- Full-stack 12-flag Apple Metal 3 (`1920×1080 high`, `0` errors):
  - `ref-into-the-ground`: `TOTAL gpu.* p50 = 13.124 ms` (down from `15.448 ms` baseline on the same base commit `-15.0%` even with 4× finer `65×65` high-tier mesh; `gpu.terrain 3.771 -> 3.217 ms`)
  - `ref-high-day`: `TOTAL gpu.* p50 = 6.535 ms` (`gpu.terrain 1.412 ms`)
  - `ref-from-the-ridge`: `TOTAL gpu.* p50 = 6.450 ms` (`gpu.terrain 1.681 ms`)
- Live Chrome Apple Metal 3 (`kulnon-berosrus/ba-bil`, `Small`, `Walk` / `3.5 km` / `12 km`, default `/` and full M1.5): verified 90° Minecraft-square coastlines completely replaced with crisp curved coves, fjords, and islands (`0` console/page/WebGPU errors).
