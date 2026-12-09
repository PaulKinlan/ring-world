---
id: render-system-space
title: "Star-centered whole-ring reveal, shadow-square ring, corona & trajectory arcs (?flags=system-space)"
milestone: M6
wave: 17
package: packages/render
owns:
  - packages/render/src/system-space/**
depends_on:
  - render-core
critical_path: false
size: M
design:
  - 04-sky-and-views.md
  - 08-performance-and-observability.md
  - 29-leaving-the-ring.md
  - 34-rendering-pipeline.md
---

## Goal

Render the star-centered whole-ring reveal when leaving the ring (`?flags=system-space`, `SYSTEM_SPACE_FLAG = 'system-space'`). Performs all star-centered coordinate conversions (`bishop` through `1 AU` Great Rings) in `Float64` normalized by `ring.radiusM` on the CPU, then executes a single coalesced HDR ray-casting pass (`order = 335`, inside `[water, resolve)`) depicting the full 360-degree inner habitable band & outer structural hull, `ring.condition` hull breaches, rotating inner shadow-square plates (`ring.light.kind === 'squares'`), central star photosphere + corona, Builders' Gate beacons, and spinward rim-port launch trajectory arcs. Skips with zero GPU draws whenever inactive.

## Consumes

- From `@arcward/core` (existing): `FRAME_UNIFORMS_WGSL`, `FrameContext`, `PASS_ORDER`, `RenderPass`, `RenderPassFactory`, `RingPos`, `RingSpec`, `absS`, `clamp`.
- From `@arcward/render` internals: `HifiFrameContext`, `SCENE_COLOR_FORMAT`, `SCENE_DEPTH_FORMAT`, `composeWgsl`.

## Produces

- `packages/render/src/system-space/types.ts`: constants, `SystemSpaceSnapshot`, `SystemSpaceBasis`, uniform layout (`160 B`).
- `packages/render/src/system-space/scene.ts`: pure deterministic `Float64` ring-to-star-centered camera basis & whole-ring / shadow-square / breach parameter builder (`buildSystemSpaceUniformsInto`).
- `packages/render/src/system-space/system-space.wgsl` + `pass.ts`: auto-discovered `SystemSpacePass` behind `flag = 'system-space'`.
- `packages/render/src/system-space/system-space.test.ts` + `pass.browser.test.ts`: Node `Float64` Great Ring precision tests, `measureBudget`, and headless Chromium WebGPU + Apple Metal 3 GPU timestamp checks.

## Definition of done

- `biome check`, `node tools/check/src/cli.ts`, `@arcward/render typecheck`, Node `system-space.test.ts`, Chromium WebGPU `pass.browser.test.ts`, and `@arcward/web build` pass cleanly (`0` raw `performance.now()` in `*.test.ts`).
- Apple Metal 3 `gpu.system-space` timestamps stay `<= 0.20 ms` laptop (`1080p`) and `<= 0.45 ms` hero (`1440p`).
- Zero edits to `packages/core`, `pnpm-lock.yaml`, `packages/render/package.json`, `packages/render/src/index.ts`, or sibling pass directories.
