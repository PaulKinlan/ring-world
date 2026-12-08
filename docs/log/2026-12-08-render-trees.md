# 2026-12-08 — `render-trees` (`#85`)

- **Tool / model:** Antigravity (`gemini-pro-next` / `@render-trees`)
- **Branch:** `antigravity/render-trees-85` (branched from `main` `68c4b3f`)
- **Task spec:** [docs/tasks/render-trees.md](../tasks/render-trees.md)
- **Issue:** `#85` (`render-trees`: Draw trees: instanced meshes near, impostors far)

## Status

In progress — draft PR opened to lock `#85`. Staging full implementation, CPU tests, synthetic workbench path, bench scene `tools/bench/scenes/great-forest-walk.ts`, and `tools/bench/gpu-checks/render-trees.ts` against `@arcward/core` plant contracts (`#80`). Upstream generators `#82` (`PR #305`, `genTreeMesh`) and `#83` (`PR #335`, `genPlants`) are currently in flight; live tile verification and headless Apple Metal 3 `--gpu-check` measurements will follow.

## Planned deliverables

- `packages/render/src/trees/bands.ts` — pure distance band math (full mesh 0..120 m, simplified mesh 120..500 m, impostor quads 500..3000 m with 100% -> 50% -> 20% rank-prefix thinning and area-preserving scale compensation, 20% dithered alpha cross-fades, `low` quality halving every distance).
- `packages/render/src/trees/residency.ts` — level-2 `genPlants` tile selection/ordering within 3 km (1.5 km on `low`), nearest-first priority queue, fixed-capacity LRU GPU slot pool, `uploadBytesPerFrame` throttling, cancellation on leave/ring change.
- `packages/render/src/trees/meshes.ts` — on-demand `genTreeMesh` request cache keyed by `(ringKey, species, variant)` backed by one shared vertex buffer and one shared uint32 index buffer, with dynamic growth / device-loss rebuild.
- `packages/render/src/trees/impostors.ts` — atlas layout math (8 azimuth views × 2 elevations, 128 px tiles, colour + normal + depth-in-alpha) and multi-frame amortized offscreen baking pass rebuilt on ring change.
- `packages/render/src/trees/shaders.ts` / `*.wgsl` — WGSL shaders for instanced mesh rendering (full/simplified LOD, cylinder curvature matching `terrain.wgsl`, lighting matching terrain including plate shadow dimming via `frame.sunDir.w`, wind sway from `attrs.y`, interleaved gradient / Bayer 20% dithered cross-fade, reversed-Z depth write), impostor baking, and impostor billboard quads (azimuth/elevation octahedral-style lookup from 8×2 atlas, depth offset, lighting matching terrain, dithered cross-fade).
- `packages/render/src/trees/pass.ts` — default-exported `RenderPassFactory` at `PASS_ORDER.trees` (220), zero steady-state allocations in `encode()`, `setJobPool(...)` hook matching `TerrainPass`, device-loss recovery via clean `destroy()`/`init()`.
- `packages/render/src/trees/synthetic.ts` + `workbench.ts` + `workbench.worker.ts` + `packages/render/workbench/trees.html` — interactive workbench supporting synthetic `PlantTile`/`TreeMesh` (and live worldgen pool once `#82`/`#83` land), preset switching, band camera stops (10 m, 200 m, 1 km, 2 km up), and auto-walk/fly.
- `tools/bench/scenes/great-forest-walk.ts` — benchmark walk scene.
- `tools/bench/gpu-checks/render-trees.ts` — headless-safe WebGPU benchmark and screenshot capture script.
