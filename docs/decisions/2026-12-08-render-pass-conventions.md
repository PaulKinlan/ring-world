# Render pass conventions

- Status: proposed
- Date: 2026-12-08
- Decided by: Claude Code (Claude Opus 5.5), render-core (#24, PR #95); for Paul to accept

## Context

Sky, terrain and atmosphere are built in parallel as passes (`RenderPass` in `@arcward/core`).
render-core had to settle a few things the contract leaves open, and later pass tasks
depend on them.

## Decision

1. **Discovery.** Every `packages/render/src/<feature>/pass.ts` default-exports a
   `RenderPassFactory`. It may also export `flag`; the pass then runs only with
   `?flags=<flag>` (the debug grid uses `debug-grid`).
2. **Targets are cleared by the core.** Before any pass runs, the scene colour
   (`rgba16float`) is cleared to black and depth (`depth32float`) to 0. Passes open their
   own render passes with `loadOp: 'load'` and `depthCompare: 'greater'` (reversed Z).
3. **Camera-relative.** `viewProj` has no translation: the camera is at the origin of the
   local frame (x = +s, y = +u, z = up). Reversed Z with an infinite far plane, near 0.05 m.
   Core's look convention (pointer right turns toward +u) puts +u on the right when facing
   +s, so the frame as seen is left-handed and the view matrix mirrors: **front faces wind
   clockwise on screen** (`frontFace: 'cw'` when culling back faces).
4. **GPU timing without the passes' help.** The core writes a timestamp in an empty compute
   pass before each pass and after the last, so passes need no timestamp code; GPU time per
   pass lands in `obs.hist('gpu.<pass name>')`.
5. **A pass that throws is dropped**, with an `obs` error, instead of stopping the frame.
6. **Output without a canvas.** With no canvas the renderer draws into a texture of a given
   size. Tests use this because GitHub's runners lose the WebGPU device when a canvas is
   presented in headless Chromium.
7. **Light uniforms** are filled by a replaceable function (`renderer.uniforms.lightFill`),
   a fixed overhead star until `@arcward/light` provides `lightUniforms`.

## Consequences

- Adding a pass edits no list and needs no timing code.
- Passes that want to skip the clear (none planned) would need a change here.
- Timestamp markers cost a few microseconds of GPU per pass; Chrome rounds timestamps to
  100 us without the WebGPU developer features flag, so single small passes read coarsely.
