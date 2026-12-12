---
id: render-fauna-workbench
title: "Close-up fauna visual inspection turntable workbench"
milestone: m3
wave: 15
package: packages/render
owns:
  - packages/render/workbench/fauna.html
  - packages/render/workbench/fauna.ts
  - packages/render/workbench/index.html
  - packages/render/src/workbench-index.test.ts
  - docs/decisions/2026-12-11-fauna-quality-hybrid-and-glb-slot.md
  - docs/tasks/render-fauna-workbench.md
  - docs/tasks/render-fauna-meshes-v2.md
  - docs/tasks/render-fauna-shader-v2.md
  - docs/tasks/fauna-glb-override-pipeline.md
depends_on: [render-fauna]
critical_path: false
size: S
design: [12-living-world.md]
---

## Goal

Provide a standalone close-up fauna inspection workbench (`packages/render/workbench/fauna.html`) that renders all 5 body plans (`grazer`, `glider`, `shoaler`, `burrower`, `construct`) on a grounded metric turntable with orbit, zoom, sun/twilight angle, gait speed, and LOD0/1/2 controls, plus committed Metal 3 baseline close-up screenshots for before/after evaluation of `render-fauna-meshes-v2` and `render-fauna-shader-v2`.

## Consumes

`FaunaPass`, `buildFaunaBatchFromItems`, `FAUNA_BODY_PLANS`, `startWorkbenchHost` (`workbench/_shared.ts`).

## Produces

- Accepted decision record `docs/decisions/2026-12-11-fauna-quality-hybrid-and-glb-slot.md` and task specs for the 4 hybrid fauna quality slices.
- `packages/render/workbench/fauna.html` + `packages/render/workbench/fauna.ts`, registered in `workbench/index.html` and `workbench-index.test.ts`.
- Committed Metal 3 baseline close-up PNGs of all 5 current body plans in the session log.

## Steps

1. Write the accepted decision record and all 4 task specs.
2. Build `workbench/fauna.ts` and `workbench/fauna.html` (flat `h = 0` metric turntable pedestal, lineup and isolated close-up modes, orbit/zoom/sun-twilight/gait/LOD controls, URL query parameters for deterministic headless captures, zero `innerHTML`, zero `!important`).
3. Register in `workbench/index.html` and bump `workbench-index.test.ts`.
4. Capture and visually inspect Metal 3 baseline close-ups of all 5 body plans.

## Definition of done

`pnpm check` passes, `workbench-index.test.ts` passes, `0` console/GPU errors in Chrome Metal 3, and all 5 baseline close-up screenshots are committed in the log.

## Out of scope

Modifying `packages/render/src/fauna/**` (owned by `render-fauna-meshes-v2`, `render-fauna-shader-v2`, and `fauna-glb-override-pipeline`).
