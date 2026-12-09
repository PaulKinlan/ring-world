---
id: render-fauna
title: "GPU-instanced procedural vertex-animated fauna rendering pass (?flags=fauna)"
milestone: M3
wave: 16
package: packages/render
owns:
  - packages/render/src/fauna/**
depends_on:
  - render-core
  - render-terrain
  - render-shadows
  - render-ambient
  - worldgen-fauna
critical_path: false
size: M
design:
  - 08-performance-and-observability.md
  - 12-living-world.md
  - 34-rendering-pipeline.md
---

## Goal

Render ring-native procedural fauna (`grazer`, `glider`, `shoaler`, `burrower`, and builder `construct` archetypes) in raw WebGPU behind `?flags=fauna` (`FAUNA_FLAG = 'fauna'`). Use static procedural indexed submeshes with skeletal-free WGSL vertex locomotion cycles, floating-origin `Float64` camera-relative transforms, `ctx.sharedColorPass` coalescing before `sceneCopy` (`PASS_ORDER.groundcover + 10 = 250`), cascaded shadow reception (`shadowAt`), and GTAO (`ambientAt`), staying comfortably under `<= 0.45 ms` hero GPU (`1440p`) and `<= 0.15 ms` laptop GPU (`1080p`) budgets with zero per-frame allocations.

## Consumes

- From `@arcward/core` (existing): `FRAME_UNIFORMS_WGSL`, `FrameContext`, `PASS_ORDER`, `RenderPass`, `RenderPassFactory`, `RingPos`, `RingSpec`, `TILE_BASE_M`, `floorMod`.
- From `@arcward/render` internal shared helpers: `HifiFrameContext` (`sharedColorPass`), `SCENE_COLOR_FORMAT`, `SCENE_DEPTH_FORMAT`, `ShadowResources`, `shadowAtWgsl`, `AmbientResources`, `ambientSampleWgsl`, `CYLINDER_MATH_WGSL`, `composeWgsl`.
- From `worldgen-fauna` / `sim-fauna` (matched structurally behind `?flags=fauna`): `FAUNA_FLAG`, `FaunaBodyPlan`, `FaunaSurface`, `FaunaSpecies`, `HerdTile`.

## Produces

- `packages/render/src/fauna/types.ts`: `FAUNA_FLAG`, `FAUNA_PASS_ORDER`, `MAX_VISIBLE_FAUNA`, `FAUNA_DRAW_DISTANCE_M`, `FaunaBodyPlan`, `FaunaRenderBatch`, `FaunaRenderItem`.
- `packages/render/src/fauna/meshes.ts`: articulated multi-part procedural vertex/index meshes for all 5 body plans (`grazer`, `glider`, `shoaler`, `burrower`, `construct`) with outward CW winding.
- `packages/render/src/fauna/batch.ts`: zero-allocation `Float64` floating-origin culling/packing into sorted `64 B` GPU instances + deterministic seeded batch helper (`buildFaunaBatchFromItems`, `generateProceduralFaunaBatch`).
- `packages/render/src/fauna/fauna.wgsl` + `pass.ts`: auto-discovered `FaunaPass` behind `flag = 'fauna'`.
- `packages/render/src/fauna/fauna.test.ts` + `pass.browser.test.ts`: Node unit invariants, `measureBudget` CPU packing benchmark, and headless Chromium WebGPU + GPU timestamp verification.

## Steps

1. Write unit tests first (`packages/render/src/fauna/fauna.test.ts`):
   - Flag exclusion (`enabledPasses` drops `fauna` when `?flags=fauna` is off).
   - Mesh geometry invariants across all 5 body plans: finite coordinates, unit normals, valid triangle indices, outward CW winding (`dot((v1 - v0) x (v2 - v0), normal) > 0`).
   - Floating-origin `Float64` `ts0`/`s` wrap across `s = 0` (`9.6e11 m`), frustum/distance culling, bucketed `bodyPlan` sorting, grounded PBR albedo clamping (`[0.02, 0.65]`), and `@arcward/perfkit` `measureBudget` (`< 0.25 ms` real / `10x` CI ceiling for 1,024 fauna).
2. Implement `types.ts`, `meshes.ts`, `batch.ts`, `fauna.wgsl`, and `pass.ts` coalescing into `sharedColorPass` with `shadowAt` and `ambientAt`.
3. Verify headless WebGPU compilation, off-flag exclusion, zero-draw empty path, animated vertex displacement, all 5 body plans, and Metal 3 GPU timestamp budget in `pass.browser.test.ts`.

## Definition of done

- `node tools/check/src/cli.ts`, `biome check`, and `@arcward/render` `typecheck` pass cleanly (`0` raw `performance.now()` in `*.test.ts`).
- `packages/render/src/fauna/fauna.test.ts` (Node) and `pass.browser.test.ts` (Chromium WebGPU) pass.
- Apple Metal 3 GPU timestamps stay `<= 0.15 ms` laptop (`1080p`) and `<= 0.45 ms` hero (`1440p`).
- Zero edits to `packages/core`, `pnpm-lock.yaml`, or sibling render passes.

## Out of scope

- Whole-ring `FaunaCatalog` & tile placement (`worldgen-fauna`, Wave M3-B).
- Local `< 400 m` boid/flee/curiosity steering (`sim-fauna`, Wave M3-B).
- Procedural bio-acoustic worklet & web flag runtime wiring (`audio-fauna` & `web/flags/fauna`, Wave M3-B).
