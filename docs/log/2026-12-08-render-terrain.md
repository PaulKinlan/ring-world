# 2026-12-08 render-terrain (issue #33)

Tool: Antigravity, model Gemini 4 Neon XHigh. Branch `antigravity/render-terrain-1`, PR #143.

## What was done

Implemented Wave 3 critical-path M1 task `render-terrain` (`docs/tasks/render-terrain.md`) strictly inside its owned paths:

- `packages/render/src/terrain/select.ts` (+ `select.test.ts`): pure CDLOD quadtree selection over `(s, u)` around the camera for levels `0..12`:
  - Split distance `range(L) = C * edge(L)` derived from screen-space error and quality (`C >= 3.5` low, `C >= 4.5` high), mathematically guaranteeing 2:1 neighbour balance (`|levelA - levelB| <= 1`) everywhere including across `ts = 0` wrap seams.
  - Morph band `[morphStart, morphEnd]` chosen from `C` so at every `L / L+1` boundary the fine tile has reached `morph = 1` while the coarse neighbour is still at `morph = 0` (zero T-junctions).
  - Exact shortest-arc tile centering via `deltaAlong` for wrap-safe distance & frustum AABB bounds (including exact inner-cylinder curvature sagitta on small rings), rim-wall clamping to `±W/2`, and zero-allocation `selectTilesInto` scratch reuse.
- `packages/render/src/terrain/cache.ts` (+ `cache.test.ts`): fixed-capacity intrusive-LRU `TileLayerPool` with O(1) touch/evict, same-frame eviction protection, strict `UploadBudget` (`uploadBytesPerFrame`), and `GpuTileCache` managing the `r32float` height (`67 × 67 × capacity`) and `r8uint` material (`65 × 65 × capacity`) `2d-array` textures sized by quality and clamped to `device.limits.maxTextureArrayLayers` (`low`: up to 256 layers / 256 KiB/frame; `high`: up to 512 layers / 512 KiB/frame). Reports `mem.terrain` via `obs.count`.
- `packages/render/src/terrain/stream.ts` (+ `stream.test.ts`): `TileStreamer` over `TileJobClient` (structurally satisfied by `@arcward/transport`'s `JobPool<GenJob, GenResult>`), prioritizing missing hole-filling coarse roots first and then screen size & distance (`distanceM / screenPx - 0.01 * screenPx`), reprioritising queued requests, cancelling tiles that left view, uploading within `uploadBytesPerFrame`, and falling back to the nearest resident ancestor with exact sub-tile `(uvOffset, uvScale)` bounds (zero holes). Includes an optional `TileStore` async seam so the follow-up OPFS cache (`docs/design/24`) and per-kind priority queues slot in without rewriting streaming. Reports `tiles.uploaded`, `tiles.resident`, `tiles.queued` via `obs.count`.
- `packages/render/src/terrain/mesh.ts` (+ `mesh.test.ts`): shared `65 × 65` surface grid + 4 edge skirts (`4,485` vertices, `26,112` `uint16` indices) with `(v00, v11)` CDLOD morph diagonal and verified CW-screen (`+z` surface, outward skirt) winding.
- `packages/render/src/terrain/materials.ts`: material albedo/roughness palette packing mirroring the 6 M1 materials in `packages/content/src/materials/*.json` (`0..5`: water, sand, grass, rock, snow, foundation).
- `packages/render/src/terrain/terrain.wgsl`: instanced CDLOD vertex + fragment shader with float64-computed tile corner offsets from floating origin, cancellation-free exact inner-cylinder placement (`sincSafe` / `2*R*sin²(θ/2)` safe from 1,000 km small rings to 1.53e11 m great rings), per-vertex CDLOD morphing, rim clamping at `±W/2`, edge skirts, seamless border-sample normals from `(TILE_QUADS + 3)²`, and smooth bilinear lit material shading using `FrameUniforms`.
- `packages/render/src/terrain/pass.ts` (+ `pass.browser.test.ts` + `__golden__/terrain-128x72.json`): `TerrainPass` (`order = 200`, `export const flag = 'render-terrain'`), following `docs/decisions/2026-12-08-render-pass-conventions.md` (`loadOp: 'load'`, `depthCompare: 'greater'`, `frontFace: 'cw'`, zero per-frame allocations in `encode`, no manual timestamp queries).
- `packages/render/src/terrain/synthetic.ts` (+ `synthetic.test.ts`, `synthetic.worker.ts`), `depth-probe.ts`, `workbench.ts`, `workbench.worker.ts`, and `packages/render/workbench/terrain.html`: standalone workbench wired to real synthetic worldgen Web Workers via `JobPool<GenJob, GenResult>` and `serveJobs`, interactive free-fly + automated `2 m <-> 50 km` fly path, live HUD, and on-demand reversed-Z depth-buffer height probe (`DepthProbePass`).
- `tools/bench/gpu-checks/render-terrain.ts`: real-GPU verification script running `workbench/terrain.html` at 1920 × 1080 low quality over the 2 m → 50 km → 2 m fly path, capturing five-height screenshots and verifying drawn-ground depth against `syntheticHeightAt`.

## Out-of-scope issues found and workarounds

Filed per `AGENTS.md` ("Report what you find"):

- **#148** (`found`, `size-S`, `contract`): `startRenderWorker` in `packages/render/src/worker.ts` currently ignores `RenderInit.worldgen` ports, and `FrameContext`/`RenderPass` in `packages/core/src/render-pass.ts` carry no `JobPool<GenJob, GenResult>`.
  - *Workaround:* `TerrainPass` accepts `pool` via constructor options and `setJobPool(pool, ringKey?)` and runs cleanly (drawing 0 tiles) when auto-discovered without a pool; the terrain workbench wires a real `JobPool` directly into `TerrainPass`.
- **#149** (`found`, `size-S`, `dependencies`): `packages/render/package.json` does not list `@arcward/content` or `@arcward/ringspec`.
  - *Workaround:* `packages/render/src/terrain/materials.ts` holds a single isolated mirror of the 6 M1 materials (`packages/content/src/materials/*.json`), and `packages/render/src/terrain/stream.ts` provides `fallbackRingKey(ring)` when no explicit `ringKey` is passed.

## Copilot round-1 review fixes (all 6 threads addressed + regression tests)

1. **Conservative per-tile height bounds & height-independent horizontal frustum wedge (`select.ts`, `pass.ts`, `select.test.ts`):** Replaced the hard-coded `[-100, 2000]` default height band with per-tile bounds lookup from resident tile/ancestor metadata (`#lookupTileHeightBounds`). Added exact derived zero-`z` horizontal wedge planes (`H0..H2`, valid whenever `|pitch| + fov/2 < pi/2`) so behind-camera and out-of-wedge tiles are still rejected when height bounds are unknown or wide, while tall peaks or rim uplift ahead are never falsely culled.
2. **Canonical `fallbackRingKey` (`stream.ts`, `stream.test.ts`):** Included every `RingSpec` geometry/worldgen/lighting/atmosphere/rim field (omitting only display `name`) so changing `rimWallHeightM`, `oceanFraction`, `condition`, `atmosphere`, `star`, or `light` always invalidates cached tiles.
3. **Fallback-ancestor eviction deadlock fix (`cache.ts`, `stream.ts`, `stream.test.ts`):** Added `TileLayerPool.unpinLayer()` and per-layer fallback dependency tracking in `TileStreamer` so a ready leaf that is the sole remaining dependent of a fallback-only ancestor unpins and replaces that ancestor in place instead of starving when the pool is full.
4. **Float64 camera-relative rim clamping (`pass.ts`, `terrain.wgsl`, `pass.browser.test.ts`):** Computed camera-relative rim bounds `(-halfW - view.u, halfW - view.u)` on CPU in float64 per frame and clamped `duUnclamped` directly against them in `terrain.wgsl`, eliminating float32 banding at large across-ring coordinates (`u = 400,000,000 m`).
5. **Smooth parent height & slope blending during CDLOD morph (`pass.ts`, `terrain.wgsl`, `pass.browser.test.ts`):** Passed the resident parent layer and quadrant opportunistically in `tileInfo.w` and blended sampled height and slopes smoothly toward the parent representation over `morph ∈ [0, 1]`, eliminating LOD-boundary height steps/popping when fine octaves are omitted from coarser tiles.
6. **Camera-revision acknowledgement in workbench & GPU check (`workbench.ts`, `workbench.worker.ts`, `tools/bench/gpu-checks/render-terrain.ts`):** Added monotonic `cameraRevision` + `wb:syncCamera` -> `ackedCameraRev` acknowledgement only after `renderer.frame()` observes `view.tick >= requestedViewTick`, ensuring five-height GPU checks never read pre-teleport stats.

## Measurements

### Unit and browser tests (headless Chromium, SwiftShader — CPU & correctness only, not GPU perf)

Command: `pnpm --filter @arcward/render exec vitest run src/terrain/ src/frame/renderer.browser.test.ts src/frame/passes.test.ts`

- Pure Node tests: 24/24 passed (`select.test.ts` 8, `cache.test.ts` 7, `stream.test.ts` 6, `synthetic.test.ts` 2, `mesh.test.ts` 1).
- Browser WebGPU tests (`pass.browser.test.ts`, 7/7 passed):
  - Deterministic golden image (`128 × 72`): **0 of 9,216 pixels differ**.
  - Great-ring (`9.6e11 m`) seam (`ts0 = 0`) vs halfway round (`~4.8e11 m`, floating-origin rebase): **0 of 9,216 pixels differ**.
  - Great-ring across-ring precision (`u = 400,000,000 m`): strict monotonic sub-metre depth progression with zero float32 quantization collapse.
  - Parent-blended CDLOD morph (`0/3/0` over `1/1/0`): `morph === 0` draws pure fine height (`10 m`) and `morph === 1` blends smoothly to parent height (`30 m`) within `< 1 m`.
  - Fly path `2 m → 200 m → 2 km → 15 km → 50 km → 15 km → 2 km → 200 m → 2 m`: **0 crack/hole pixels** at all 9 stops; drawn reversed-Z depth matches walked `syntheticHeightAt`; 438 tiles uploaded (`135.4 tiles/s`), mean request-to-visible `185.8 ms`, resident capped at `256/256`.
  - Render CPU per frame (25 moving frames after 5 warm-up frames): **`0.210 ms` total (`0.199 ms` terrain pass)** vs `2 ms` budget.
- Existing `renderer.browser.test.ts` (5/5) and `passes.test.ts` (1/1): unchanged, 100% green (`terrain` runs only behind `?flags=render-terrain`).

### Real-GPU check on macOS (`apple metal-3`, post-review fixes)

Command: `node tools/bench/gpu-checks/render-terrain.ts --seconds=8` (headed Chromium `159.0.8154.6`, `darwin arm64`, `apple metal-3`, `1920 × 1080`, `dpr 1`, `low` quality, 2 m ↔ 50 km fly path, 2 synthetic worldgen workers):

- **Frame rate:** `1,177.8 fps` (`0.85 ms/frame` total wall-clock including terrain, tone map, and present — well under the `4 ms` terrain GPU budget at 1080p low quality).
- **Streaming:** `466` tiles uploaded (`42.9 tiles/s` steady along fly path), mean request-to-visible **`13.9 ms`**, resident `256/256`, `0` errors.
- **CPU histograms (5 s window, 5,962 frames):**
  - `render.frame`: **p50 `0.123 ms`**, p95 `0.175 ms`, p99 `0.209 ms`, max `1.020 ms` (budget: `< 2 ms`).
  - `render.encode`: p50 `0.116 ms`, p95 `0.168 ms`, p99 `0.193 ms`, max `1.005 ms`.
  - `render.uniforms`: p50 `0.027 ms`, p95 `0.050 ms`.
  - `render.submit`: p50 `0.027 ms`, p95 `0.030 ms`.
  - `render.read`: p50 `0.015 ms`, p95 `0.015 ms`.
- **GPU timestamp note:** `gpu.terrain`, `gpu.tonemap`, and `gpu.depth-probe` all reported `0.000 ms` across 1,490 timed frames because Apple Metal 3 optimizes away `render-core`'s empty-compute-pass timestamp markers (`packages/render/src/device/gpu-timer.ts`); total uncapped frame time (`0.85 ms` at 1,177.8 fps) bounds combined terrain + tonemap GPU time strictly below `0.85 ms` vs the `4 ms` budget.
- **Five-height visual inspection & drawn-ground vs walked-ground (`heightAt`) depth probe:**

| Altitude (m) | Drawn tiles | Missing | Max height error vs `syntheticHeightAt` (m) | Visual inspection (1920 × 1080) |
| ---: | ---: | ---: | ---: | --- |
| 2 | 206 | 0 | 0.004 | Smooth sunlit grass hills, rising ring arch curvature visible ahead, 0 cracks/holes |
| 200 | 192 | 0 | 0.048 | Rolling hills, rock outcrops, distant snow peaks and rising ring horizon, 0 cracks/holes |
| 2,000 | 126 | 0 | 1.214 | Alpine ridges, snow highlands, inland sea, seamless LOD transitions, 0 cracks/holes |
| 15,000 | 71 | 0 | 9.140 | High-altitude ranges & sunlit sea glint, 0 cracks/holes (delta from omitted fine octaves) |
| 50,000 | 47 | 0 | 22.024 | Orbital-altitude view, seamless coarse tiles, 0 cracks/holes (delta from omitted fine octaves) |

## What is left / follow-ups

- Wire `RenderInit.worldgen` into a `JobPool<GenJob, GenResult>` in `render-core` / `FrameContext` (#148) and add `@arcward/content` + `@arcward/ringspec` to `packages/render/package.json` (#149).
- Integrated-GPU (non-Apple-Silicon laptop) confirmation via `pnpm bench --gpu-check render-terrain` once `bench-harness` (#28) lands; PR carries `needs-gpu-check` until Paul runs it if desired.
- OPFS disk tile cache (`TileStore` seam ready in `stream.ts`) and per-kind priority queues (`TileJobClient` seam ready) in their follow-up task.
