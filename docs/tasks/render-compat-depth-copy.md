---
id: render-compat-depth-copy
title: "A scene depth copy as r32float, so passes stop reading depth textures directly"
milestone: ideas
wave: 28
package: packages/render
owns:
  - packages/render/src/frame/depth-copy.ts
  - packages/render/src/frame/depth-copy.test.ts
  - packages/render/src/wgsl/depth-copy.wgsl
depends_on: [render-compat-device-limits]
critical_path: false
size: M
design: [50-reach-more-machines.md, 34-rendering-pipeline.md]
---

## Goal

On a compatibility device, `textureLoad` on a depth texture and depth with a
non-comparison sampler are not allowed (37 passes in the audit). A small pass copies scene
depth into an `r32float` texture once a frame, and a shared WGSL helper reads it, so a
pass can switch to it with a one-line change.

Decision `2026-12-20-build-a-compatibility-level`.

## Consumes

The frame's depth target and pass order (`packages/render/src/frame`); `feature-level.ts`
from `render-compat-device-limits`.

## Produces

- `DepthCopyPass`: runs only on a compatibility device, right after the prepass.
- `depth-copy.wgsl`: `sceneDepthAt(px)` that reads either the depth texture (core) or the
  copy (compatibility), selected by a pipeline constant.
- A list in the log of the passes on the cut-down list (see `render-compat-level`) that
  read depth, for their owners to switch, each as a one-line follow-up issue.

## Steps

1. Tests first: the copy matches the depth texture to float precision on a core device;
   on core the pass costs zero draws.
2. Build the pass and the helper.
3. Switch the passes of the cut-down list, one small pull request each if they belong to
   other tasks, or open issues for them.

## Definition of done

`pnpm check` passes; the audit's depth-read count for the cut-down list is 0.

## Out of scope

Passes not on the cut-down list.
