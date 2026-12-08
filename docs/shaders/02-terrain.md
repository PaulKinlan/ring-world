# 02. CDLOD Instanced Terrain Pass (`order = 200`) & Depth Probe (`order = 250`)

- **Passes:**
  - `TerrainPass` (`name = 'terrain'`, `order = PASS_ORDER.terrain = 200`, `export const flag = 'render-terrain'`)
  - `DepthProbePass` (`name = 'depth-probe'`, `order = 250`, diagnostic compute pass used in tests and GPU checks; completely idle unless `samplePixels()` is called)
- **Source files:**
  - `packages/render/src/terrain/pass.ts` — pipeline, GPU cache lifecycle, float64 instance packing, zero-alloc `encode()`
  - `packages/render/src/terrain/terrain.wgsl` — instanced CDLOD vertex + fragment shader
  - `packages/render/src/terrain/mesh.ts` — shared 65×65 grid + 4 edge skirts (`4,485` verts, `26,112` `uint16` indices)
  - `packages/render/src/terrain/select.ts` — pure CDLOD quadtree selection (levels `0..12`), 2:1 balance, exact wrap, 8-plane conservative frustum culling
  - `packages/render/src/terrain/cache.ts` — intrusive-LRU `TileLayerPool`, `UploadBudget`, `GpuTileCache` (`r32float` height + `r8uint` material 2D texture arrays)
  - `packages/render/src/terrain/stream.ts` — `TileStreamer` over `JobPool<GenJob, GenResult>`, nearest-ancestor fallback, deadlock-free fallback unpinning, `TileStore` OPFS seam
  - `packages/render/src/terrain/materials.ts` — 6 M1 material albedo/roughness entries mirroring `@arcward/content` (`#149`)
  - `packages/render/src/terrain/depth-probe.ts` — reversed-Z `depth32float` compute readback + float64 `invertCylinder()`
- **Targets:** reads/writes `scene colour` (`rgba16float`, `loadOp: 'load'`) and `scene depth` (`depth32float`, `depthLoadOp: 'load'`, `depthWriteEnabled: true`, `depthCompare: 'greater'`), `cullMode: 'back'`, `frontFace: 'cw'`.
- **GPU budget:** `4.0 ms` at 1080p integrated GPU (M1) / `1.8 ms` laptop, `2.2 ms` hero (M1.5). Render CPU budget: `< 2.0 ms/frame`.
- **M1 real-GPU baseline (`apple metal-3`, 1920×1080, dpr 1, low quality, PR #143):** `1,177.8 fps` (`< 0.85 ms` total frame), `render.frame` CPU p50 `0.123 ms` / p95 `0.175 ms`, streaming `42.9 tiles/s` (mean request-to-visible `13.9 ms`), max drawn-vs-walked height error `0.004 m` at 2 m altitude, 0 cracks/holes across 2 m ↔ 50 km.

## Shared mesh geometry (`mesh.ts`)

Every visible tile instances the same static vertex/index buffer (`TILE_QUADS = 64`):

- **Surface grid:** `65 × 65 = 4,225` vertices (`gridPos = (gx, gy, 0, 0)`, `gx, gy ∈ [0..64]`).
- **Four edge skirts:** `4 × 65 = 260` vertices (`gridPos = (gx, gy, 1, 0)`), hanging outward (`-h`) by `skirtDepthM = max(4, edgeM * 0.04)` to seal any residual LOD step.
- **Total:** `4,485` vertices (`16 B` stride, `float32x4` at `@location(0)`), `26,112` `uint16` indices (`8,704` triangles).
- **CDLOD diagonal:** Each quad splits along `(v00, v11)` so when odd vertices morph toward even coarse vertices, degenerate triangles collapse cleanly along coarse edges with zero cracks or T-junctions.
- **Winding:** All surface triangles have `(v10 - v00) × (v11 - v00) = +z` and skirt triangles face outward, matching `frontFace: 'cw'` in Arcward's mirrored left-handed camera frame.

## Bind group layout (`@group(0)`)

| Binding | Stage | Resource | Format / Size | Purpose |
| ---: | --- | --- | --- | --- |
| `0` | `VERTEX \| FRAGMENT` | `frame: FrameUniforms` | Uniform, `528 B` | Camera matrices, floating origin, ring, sun, time |
| `1` | `VERTEX \| FRAGMENT` | `terrain: TerrainParams` | Uniform, `272 B` | 16 material `(r, g, b, roughness)` slots + float64 camera-relative rim limits |
| `2` | `VERTEX` | `tiles: array<TileInstance>` | Read-only storage, `64 B × 1024` (`64 KiB`) | Per-visible-tile instance descriptors (`MAX_DRAW_TILES = 1024`) |
| `3` | `VERTEX` | `heightTex` | `texture_2d_array<f32>` (`r32float`, `unfilterable-float`) | `67 × 67 × capacity` border-padded heights (m); `capacity = min(256/512, maxTextureArrayLayers)` |
| `4` | `FRAGMENT` | `materialTex` | `texture_2d_array<u32>` (`r8uint`, `uint`) | `65 × 65 × capacity` material IDs (`0..5`: water, sand, grass, rock, snow, foundation) |

### `TerrainParams` layout (`272 B`, `terrain.wgsl:10-17`)

| Field | Offset (B) | Contents |
| --- | ---: | --- |
| `materials[0..15]` | 0 | `array<vec4<f32>, 16>`: `rgb` linear albedo, `a` roughness |
| `world` | 256 | `x = -halfW - view.u` (south rim, f64 on CPU), `y = +halfW - view.u` (north rim, f64 on CPU), `z = rimWallHeightM`, `w = 0` |

### `TileInstance` layout (`64 B`, `terrain.wgsl:19-30`)

| Field | Offset (B) | Lanes (`x, y, z, w`) |
| --- | ---: | --- |
| `originAndEdge` | 0 | `tileOriginS` (m from `ctx.origin`, f64 `deltaAlong`), `tileOriginU` (`tu*edge - origin.u`, f64), `edgeM = 64 * 2^level`, `skirtDepthM` |
| `atlasUvAndStep` | 16 | `uvOffsetS`, `uvOffsetU` (sub-tile offset inside ancestor fallback), `uvScale` (`1 / 2^ancestorDelta`), `sampleStepM = tileEdgeM(residentLevel) / 64` |
| `morphParams` | 32 | `morphStart` (m), `morphEnd` (m), `refH` (camera ground ref height, m), `parentSampleStepM` (`0` if no resident parent) |
| `tileInfo` (`vec4<u32>`) | 48 | `x = residentLayer`, `y = selectedLevel`, `z = residentLevel`, `w = packedParent` (`bit 31` = hasParent, `bits 2..30` = parentLayer, `bit 1` = `subU`, `bit 0` = `subS`) |

## Vertex shader stages (`terrain.wgsl:127-229`)

1. **Per-vertex CDLOD morph factor:** Computes Euclidean distance `morphDist` from unmorphed reference vertex `(rawDs, rawDu, refH - camH)` to camera (matching `select.ts` exactly) and `morph = clamp((morphDist - morphStart) / (morphEnd - morphStart), 0, 1)`. Slides odd grid vertices smoothly onto even coarse grid positions (`morphedGrid = gridPos.xy - fract(gridPos.xy * 0.5) * 2.0 * morph`).
2. **Float64-backed rim clamping:** Clamps camera-relative `duUnclamped` directly against `terrain.world.xy` (`-W/2 - camU` and `+W/2 - camU`), avoiding any float32 reconstruction of absolute `u` (verified sub-metre precision at `u = 400,000,000 m`).
3. **Seamless border-padded height & slope sampling (`sampleHeightAndSlope`):**
   - Texels `1..65` hold the `65 × 65` tile samples; texels `0` and `66` hold the 1-sample border halo (`67 × 67` total).
   - At integer grid vertices (`fx == 0 && fy == 0`), computes exact centered finite differences from the 5 cross taps (`h, hL, hR, hD, hU`) — guaranteeing **bit-identical normals** across adjacent tiles and wrap seams.
   - Along grid edges (`fx == 0` or `fy == 0`), uses 6 taps for exact cross-edge slope; in strictly interior morphed cells, uses 4 bilinear taps.
4. **Parent height & slope morph blending:** When `morph > 0` and bit 31 of `tileInfo.w` is set, samples the resident parent layer at its corresponding quadrant UV and mixes `h`, `dhds`, and `dhdu` toward the parent by `morph` — eliminating height popping when coarser levels omit fine octaves.
5. **Exact cancellation-free cylinder placement:** Applies `sincSafe(θ)` and `2 * sin²(θ/2)` to place `camRelPos` accurately onto the inner cylinder of radius `R = max(1000, frame.ring.x)`, and rotates `localN = normalize(-dhds, -dhdu, 1)` along the cylinder arc by `θ = ds / R`.

## Fragment shader (`terrain.wgsl:231-272`)

- Performs a smooth 4-tap bilinear lookup into `materialTex` (`r8uint`, `65 × 65`) via `textureLoad` + `terrain.materials[]` palette indexing.
- Shades with Blinn-Phong specular (`shininess = mix(96, 4, roughness²)`, `specWeight = mix(0.32, 0.02, roughness)`), direct star diffuse (`albedo * sunCol * ndotl * sunVis * 2.2`), and star-visibility-scaled sky/ground hemisphere ambient.

## Diagnostic `DepthProbePass` (`order = 250`, `depth-probe.ts`)

- Compute shader (`@workgroup_size(16)`) reading up to 16 pixel coordinates from `ctx.depthView` (`texture_depth_2d`, `textureLoad`) and unprojecting via `frame.invViewProj`.
- Defers `device.queue.onSubmittedWorkDone()` + `readBuf.mapAsync(GPUMapMode.READ)` via `queueMicrotask()` so `Renderer.frame()` has always called `device.queue.submit()` first.
- Inverts the exact cylinder placement on CPU in float64 (`invertCylinder(x, y, z, camH, radiusM)`) to verify rendered ground height against `heightAt`.

## Planned M1.5 upgrades

- **Prepass & depth-equal shading (`order = 150` / `200`):** Add depth/normalRoughness/motion prepass variant so lit terrain draws with `depthCompare: 'equal'` and reads `ambientAt()` (GTAO) and `shadowAt()` (height-field shadows + CSM).
- **Hybrid scanned CC0 surface materials (`#150` / `render-surface-materials`):** Blend 2 (laptop) to 4 (hero) height/normal/roughness detail maps per pixel with triplanar steep-slope projection and distance fade.
- **View-weighted priority & look-ahead streaming (`#212`):** Extend the existing distance/screen-size priority heap (`stream.ts` + `JobPool`) and out-of-view cancellation with view-dot weighting and high-speed velocity look-ahead prefetch.
