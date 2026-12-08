---
id: render-terrain
title: "Terrain pass: quadtree LOD, tile streaming and cylinder placement"
milestone: M1
wave: 3
package: packages/render
owns:
  - packages/render/src/terrain/**
  - packages/render/workbench/terrain.html
  - tools/bench/gpu-checks/render-terrain.ts
depends_on: [render-core, transport]
critical_path: true
size: L
design: [04-rendering.md, 03-procedural-generation.md, 08-performance-and-observability.md]
---

## Goal

Near and far terrain from footstep to a few hundred kilometres, streamed from the
worldgen pool, with no cracks, no holes and no popping a person notices.

## Consumes

`TileKey`, `TileData`, coord helpers and `deltaS` from `core`; `JobPool<GenJob, GenResult>` from
`transport`; frame context and floating origin from `render-core`.

## Produces

`terrain/pass.ts` (order 200) and its helpers, one file each:

- `select.ts`: CDLOD selection over `(s, u)` around the camera for levels 0 to 12,
  using distance and screen-space error, respecting the rim edges and wrapping in `s`.
  Pure; returns a list of `TileKey` with morph factors.
- `stream.ts`: requests missing tiles from the pool with priority by screen size and
  distance, cancels tiles that left the view, falls back to the nearest resident parent.
- `cache.ts`: a fixed pool of layers in an `r32float` texture array for heights (and
  `r8uint` for materials), sized by quality; least recently used eviction; at most
  `uploadBytesPerFrame` uploaded per frame.
- `terrain.wgsl`: one shared 65 × 65 grid mesh, instanced per tile; vertex position
  relative to the tile corner, plus the tile's float64-computed offset from the
  floating origin; exact cylinder placement with curvature; CDLOD morph; skirts;
  normals from the border samples; simple lit shading with material colours.

## Steps

1. Tests on `select.ts` and `cache.ts` (pure): neighbours differ by at most one level;
   wrap at `ts = 0`; the same camera always gives the same selection; cache never
   exceeds its pool.
2. Workbench with a synthetic worldgen worker (a cheap analytic height function in
   the workbench folder) so this task does not wait for `worldgen-terrain`.
3. Implement the pass. Measure: render CPU per frame, tiles per second, time from
   request to visible.

## Definition of done

Flying from 2 m to 50 km and back on the synthetic terrain shows no cracks or holes
(screenshots in the PR); render CPU under 2 ms per frame; terrain GPU under 4 ms at
1080p on an integrated GPU at low quality; numbers in the log.

## Needs a real GPU

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check render-terrain` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Terrain GPU time (budget 4 ms at 1080p, low quality, integrated GPU) and render CPU time on the fly path from 2 m to 50 km and back; full-resolution screenshots at five heights; a capture of the fly path to look for cracks and pops; the check that drawn ground matches walked ground (heights sampled from the depth buffer against `heightAt`).

## Out of scope

Vegetation, editable volumes (M2), aerial perspective (`render-atmosphere`). The OPFS
tile cache keyed by generator version, seed and tile, and per-kind priority queues from
`docs/design/24` (PR 8), are a follow-up task; keep `stream.ts` shaped so they slot in.
