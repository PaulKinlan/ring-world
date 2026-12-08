---
id: m2-digging-mesh
title: "Smooth volume meshing and seam-free rendering for edited terrain chunks"
milestone: M2
wave: 10
package: packages/render
owns:
  - packages/render/src/digging/**
  - packages/render/workbench/digging.html
  - tools/bench/gpu-checks/m2-digging-mesh.ts
depends_on: [render-terrain, worldgen-terrain, render-hifi-integration]
critical_path: true
size: M
design: [10-digging-and-building.md, 04-rendering.md, 05-architecture.md, 08-performance-and-observability.md, 21-player-movement-and-camera.md, 34-rendering-pipeline.md]
---

## Goal

Turn sparse edited 3D terrain-density chunks into smooth, multi-material indexed triangle
meshes and draw them seamlessly inside the untouched height-field terrain pass (design 10,
behind `?flags=digging`). Untouched terrain stays on the existing level-of-detail height
field at zero volume cost; only chunks carrying player edits are converted to volume meshes
(plus a simplified distant mesh so large quarries, trenches and earthworks remain readable
from afar). Meshing runs off the main thread in bounded slices per frame so digging feels
immediate without frame stalls, and exposing the sculpted foundation datum renders a smooth,
distinct, unbreakable rock-floor surface.

## Consumes

- Existing rendering primitives from `@arcward/core` and `packages/render`: `RingPos`,
  `TILE_BASE_M` (64 m), `deltaPosS`, `MaterialId`, `FRAME_UNIFORMS_WGSL`,
  `CYLINDER_MATH_WGSL`, `OCTAHEDRAL_WGSL`, `HifiFrameContext`, `FrameHookPass`, and the
  neutral M1.5 shader hooks (`ambient-at.wgsl`, `shadow-at.wgsl`).
- Conventions from decision `2026-12-08-render-pass-conventions`: local camera-relative
  float32 vertex offsets `(ds, du, dh)` computed from float64 chunk origins, clockwise
  front-face winding, reversed-Z infinite far plane (`depthCompare: 'greater'`, and
  `'equal'` when the HiFi prepass ran), and `rgba16float` HDR scene colour.
- A read-only density-chunk view structurally compatible with `m2-digging-volume`'s
  `PaddedChunkField` (`{ size, sdf, material }`, row-major
  `idx = (lh * size + lu) * size + ls`): signed density (`Int8Array` narrow-band or
  `Float32Array`, `sdf >= 0` solid and `sdf < 0` air matching `heightAt - h`, with optional
  polarity inversion for negative-inside callers) and primary `MaterialId` per sample
  corner (identifying foundation via `foundationMaterialId`). Each axis carries
  `size = span + 2` samples (`0 .. span + 1`) for a half-open edge lattice of `span` cells
  (`16³` → `18³`, `32³` → `34³`): index `0` is the 1-voxel leading ghost apron
  (`local = -1`), indices `1 .. span` are the chunk's owned edge origins
  (`local = 0 .. span - 1`), and index `span + 1` is the shared upper boundary sample
  (`local = span`). Dual-cell gradients are evaluated strictly from each cell's own
  `2 × 2 × 2` corners (avoiding the `span + 3` layout that symmetric corner-centered
  central differences over `span + 1` corners would require). Live worker streaming
  connects to `m2-digging-volume` (`fillPaddedChunk(..., { spanVoxels, lod })`, and any
  additive `contract-digging` PR for shared job/chunk types) once those merge; add
  `m2-digging-volume` and `contract-digging` to `depends_on` when claiming this task if
  both specs are on `main`.
- Terrain cutout coordination: `TerrainPass` skips or discards untouched height-field
  footprints covered by a resident edited chunk across **every** selected terrain LOD level
  (both fine and coarse tile batches in `packages/render/src/terrain/pass.ts:798-845`), and
  in **both** the main colour pass and the HiFi depth prepass, via a small additive
  read-only mask seam (filed/landed separately when integrating, without bloating this
  task's `owns`), so distant excavations drawn at `lod: 1` are never occluded by coarser
  untouched height-field tiles.

## Produces

- `packages/render/src/digging/surface-nets.ts`: pure, deterministic zero-DOM isosurface
  extractor (`meshDensityChunk(chunk, out?): DigChunkMesh`) using Naive Surface Nets
  (smooth quad extraction triangulated consistently along the shorter diagonal with shared
  indexed vertices and 8-corner trilinear density-gradient normals — no Minecraft-style
  stepped cubes).
  - Supports uniform padded voxel spans (`16³` storage blocks with `18³` samples and `32³`
    meshing blocks with `34³` samples at `1 m` base spacing, using the exact half-open
    `0 .. span + 1` sample indexing above — sample `0` leading ghost apron, `1 .. span`
    owned edge origins, `span + 1` shared upper boundary corner — with dual vertices over
    the `span + 1` cells spanning `[0, span]` and owned crossing quads strictly on
    `[1, span]`, matching `m2-digging-volume`'s `PaddedChunkField` without repacking; note
    a closed `[0, span]` grid with symmetric outer halos on both sides of `span + 1`
    corners would require `span + 3` = `35` samples and is not used here).
  - Outputs compact transferable typed arrays: camera-origin-relative `positions`
    (`Float32Array`, xyz in chunk-local metres), octahedral or `snorm8x4` `normals`,
    `materials` (`Uint8Array` storing primary `MaterialId` and foundation marker bit),
    `indices` (`Uint32Array` or `Uint16Array` when vertex count `< 65_536`), tight local
    AABB bounds for frustum culling, and exact `vertexCount` / `indexCount`.
  - Produces `0` triangles immediately (fast-path skip) for uniformly solid or uniformly air
    chunks.
  - Emits exact clockwise front-face winding verified against the outward-into-air density
    normal (`(v1 - v0) × (v2 - v0)` aligned with `-grad(sdf)` when `sdf >= 0` is solid,
    matching `packages/render/src/terrain/mesh.ts`).
  - Handles the seam where an edited `32³` chunk borders an untouched `1 m` height-field
    tile by snapping perimeter vertices on untouched faces directly to the underlying
    height-field elevation and analytical normal so zero hairline cracks or T-junction
    sky leaks appear.
  - Supports a `2×` decimated / half-resolution far-LOD extraction mode (`lod: 1` on `16³`
    effective cells with a short downward skirt) so large excavations remain visible beyond
    near-field volume distance until merged back into overview scale.
- `packages/render/src/digging/atlas-pool.ts`: GPU sub-allocated vertex/index buffer pool
  and per-chunk slot table supporting incremental upload, slot recycling on undo/revert to
  empty, zero steady-state per-frame buffer allocation, and explicit `destroy()` cleanup.
- `packages/render/src/digging/pass.ts` + `packages/render/src/digging/digging.wgsl`:
  auto-discovered `RenderPass` (`flag = 'digging'`, implementing `FrameHookPass`, running
  immediately beside `TerrainPass` with both main colour and HiFi `fsPrepass` entry points
  writing octahedral normal + roughness + material flag + static motion vectors derived from
  `frame.prevViewProj`).
  - Applies curved inner-cylinder projection via `CYLINDER_MATH_WGSL` using per-chunk
    float64-to-camera-relative float32 origins (`deltaPosS`), so digs work cleanly across
    the `s = 0` wrap seam and on great rings (`R ~ 1.53e11 m`) with zero jitter.
  - Uses triplanar shading blended by material id so vertical shaft walls, ceilings and
    overhangs never stretch like height-field planar UVs; renders the unbreakable
    foundation layer as dark, smooth low-roughness structural substrate distinct from rock.
  - Bounds main-thread GPU mesh uploads and optional worker remesh completions per frame
    (default cap: at most `4` chunk uploads or `0.5 ms` CPU enqueue slice per frame, sorting
    dirty chunks nearest to the camera/edit ray first), emitting `obs` counters and
    histograms (remesh time, active chunk count, pool byte usage).
- `packages/render/workbench/digging.html`: standalone workbench loading synthetic flat,
  sloped and cliff density chunks with interactive spherical carve, fill and flatten brush
  stamps, an exposed foundation slab toggle, wireframe / seam-gap inspection toggle, and a
  deterministic stress scene of `64` edited chunks.
- `apps/web/src/flags/m2-digging-mesh.ts` (or hooked behind `?flags=digging` once
  `m2-digging-volume` integrates): switches the pass on in the deployed app with zero cost
  when the flag is off.

## Steps

1. **Tests first (`packages/render/src/digging/surface-nets.test.ts`, Node):**
   - Uniformly solid and uniformly air chunks return `vertexCount = 0, indexCount = 0`.
   - Planar height-field SDF extracts a watertight smooth grid matching the plane height
     within `1e-4 m`, with all triangle normals aligned to the outward-into-air normal
     (`-grad(sdf)` for `sdf >= 0` solid) and clockwise front-face winding.
   - Spherical cavity and cylindrical tunnel yield closed interior surfaces with zero
     degenerate triangles, zero NaN normals and consistent outward-into-air winding.
   - Two adjacent edited chunks share exact perimeter vertex coordinates (max gap `< 1e-4 m`)
     with continuous normals across the shared face, including across `s = 0`.
   - An untouched border face snaps directly to the supplied height-field elevation (zero
     vertical seam gap) and preserves the foundation material flag on cells touching the
     foundation datum.
   - Determinism: identical chunk density and material inputs produce byte-identical vertex
     and index buffers.
   - Throughput benchmark test for `meshDensityChunk` on a half-filled noisy `32³` chunk
     (budget `<= 2 ms`; CI test asserts `<= 20 ms`, 10× per `AGENTS.md` rule 9, and logs
     the measured median).
2. Implement `surface-nets.ts` (including `lod: 1` far mesh and perimeter height-field
   snap).
3. Implement `atlas-pool.ts` with unit tests (`atlas-pool.test.ts`) covering allocation,
   update-in-place, freeing back to empty, fragmentation reuse and `maxBytes` headroom.
4. Implement `digging.wgsl` and `pass.ts` (WGSL compiles via `assertCompiles`, main pass +
   `fsPrepass`, `obs` metrics, `destroy()` releases every GPU buffer).
5. Build `packages/render/src/digging/pass.browser.test.ts`: verifies WGSL compilation (main
   + `fsPrepass`), draws a carved crater + horizontal overhang tunnel on WebGPU without
   validation errors, verifies depth-`equal` agreement with `fsPrepass` (zero dropouts),
   checks zero frame draw calls when zero edited chunks are resident, and validates clean
   reset/destroy.
6. Build `packages/render/workbench/digging.html` and
   `tools/bench/gpu-checks/m2-digging-mesh.ts`, wire the flag entry behind `?flags=digging`
   when off-by-default safe, and commit screenshots plus real-GPU timings to
   `docs/log/gpu/YYYY-MM-DD-m2-digging-mesh.md`.

## Definition of done

- Pure Node and headless WebGPU tests pass under `pnpm check`.
- Zero allocations in steady-state `DiggingPass.encode()` and zero GPU work when no edited
  chunks are resident or when the flag is off.
- CPU budgets met and recorded in the log (proposed initial targets; add to
  `packages/core/src/budgets.ts` in the `contract-digging` PR):
  - `meshDensityChunk` (`32³`, `lod: 0`): `<= 2 ms` median in a worker.
  - `DiggingPass.encode()` + bounded upload drain: `<= 0.5 ms` CPU per frame with `64`
    resident edited chunks (`<= 4` dirty uploads drained per frame).
- Smooth overhang, vertical shaft wall (triplanar shading with no stretching), exposed
  dark foundation floor, and untouched height-field perimeter join show zero visible cracks
  or winding holes on small and great ring scales (including across `s = 0`).
- **Needs a real GPU:**
  - Headless GPU check (`tools/bench/gpu-checks/m2-digging-mesh.ts`) at `1920×1080`
    (`laptop`) and `2560×1440` (`hero`) with `64` carved chunks (crater, vertical shaft to
    foundation, horizontal tunnel) showing `gpu.digging` `<= 0.8 ms` p95 (`laptop`) and
    `<= 1.2 ms` p95 (`hero`), `0` WebGPU validation errors, and visually inspected PNGs
    (crater rim seam join, inside overhang tunnel, exposed foundation floor, far `lod: 1`
    excavation view, and wireframe mode).
  - Real-GPU verification on a great ring across the `s = 0` wrap seam confirming no vertex
    shimmer while walking inside a dug tunnel.

## Out of scope

- Sparse 3D density storage, brush edit operations, sculpted foundation-depth function,
  persistence and edit serialization (`m2-digging-volume`).
- Shared `@arcward/core` digging contracts, chunk-key layouts, worker job unions and
  `BUDGETS` lines (`contract-digging`).
- Sim dig tool input, reach/hardness timing, capsule collision inside tunnels and raycast
  against edited volumes (follow-up `sim-digging` task).
- Destruction debris particles, dust puffs, camera shake and digging audio (cosmetic
  feedback follow-ups in `render` and `audio`).
- Modular building placement and blueprints (later M2 building tasks).
- Modifying `/r/...` untouched ring addresses or multiplayer edit replication (M4, design
  22).
- Natural generated underground cave networks (design 16).
