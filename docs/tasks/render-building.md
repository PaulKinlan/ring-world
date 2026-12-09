---
id: render-building
title: "GPU-instanced weathered modular building structures pass (?flags=building)"
milestone: M4
wave: 17
package: packages/render
owns:
  - packages/render/src/building/**
depends_on:
  - render-core
  - render-terrain
  - render-shadows
  - render-ambient
critical_path: false
size: M
design:
  - 08-performance-and-observability.md
  - 10-digging-and-building.md
  - 34-rendering-pipeline.md
---

## Goal

Render player-built modular structures (`timber-beam`, `stone-wall`, `roof-slate`, `alloy-strut`, `shelter-beacon`) in raw WebGPU behind `?flags=building` (`BUILDING_FLAG = 'building'`). Packs up to `2,048` architectural instances via zero-allocation `Float64` floating-origin wrapping into bucketed `64 B` GPU instances (`<= 5` instanced draw calls), draws into `ctx.sharedColorPass` (`order = 212`, right after `terrain`/`digging` and strictly before `trees`/`sceneCopy`), applies province-tinted linear PBR `[0.02, 0.65]`, weathering grain, `shadowAt`, and `ambientAt`, and illuminates steady warm beacon light inside enclosed shelters without flashing.

## Consumes

- From `@arcward/core` (existing): `FRAME_UNIFORMS_WGSL`, `FrameContext`, `PASS_ORDER`, `RenderPass`, `RenderPassFactory`, `RingPos`, `RingSpec`, `deltaPosS`, `floorMod`.
- From `@arcward/render` internals: `HifiFrameContext`, `SCENE_COLOR_FORMAT`, `SCENE_DEPTH_FORMAT`, `ShadowResources`, `shadowAtWgsl`, `AmbientResources`, `ambientSampleWgsl`, `CYLINDER_MATH_WGSL`, `composeWgsl`.
- Paired structurally with `sim-building`: `BuildingPartKind` (`timber-beam`, `stone-wall`, `roof-slate`, `alloy-strut`, `shelter-beacon`) and `BuildingRenderBatch`.

## Produces

- `packages/render/src/building/types.ts`: constants, `BuildingPartKind`, `BuildingRenderBatch`, `BuildingRenderItem`.
- `packages/render/src/building/meshes.ts`: chamfered architectural meshes for all 5 structural part kinds with verified outward CW winding (`32 B` vertex stride).
- `packages/render/src/building/batch.ts`: zero-allocation `Float64` ring-seam wrapping, caching `BuildingPackScratch`, province tinting clamped to `[0.02, 0.65]`, and procedural settlement preview helper.
- `packages/render/src/building/building.wgsl` + `pass.ts`: auto-discovered `BuildingPass` behind `flag = 'building'`.
- `packages/render/src/building/building.test.ts` + `pass.browser.test.ts`: Node unit invariants, `measureBudget` CPU packing check, and headless Chromium WebGPU + GPU timestamp verification.

## Definition of done

- `biome check`, `node tools/check/src/cli.ts`, `@arcward/render typecheck`, Node `building.test.ts`, Chromium WebGPU `pass.browser.test.ts`, and `@arcward/web build` pass cleanly (`0` raw `performance.now()` in `*.test.ts`).
- Apple Metal 3 `gpu.building` timestamps stay `<= 0.15 ms` laptop (`1080p`) and `<= 0.35 ms` hero (`1440p`).
- Zero edits to `packages/core`, `pnpm-lock.yaml`, `packages/render/package.json`, `packages/render/src/index.ts`, or sibling pass directories.
