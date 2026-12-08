# @arcward/render

WebGPU in the render worker: device, frame loop, passes (sky, terrain, atmosphere, debug).

- **Layer:** 6. May depend only on packages of a lower layer: `@arcward/core`, `@arcward/transport`, `@arcward/obs`, `@arcward/content`, `@arcward/ringspec`, `@arcward/light`.
- **Tasks:** `render-core`, `render-sky`, `render-terrain`, `render-atmosphere`, `light-artificial` (see `docs/tasks/`, and the matching GitHub issue).
- **Plan:** `docs/plan/2026-12-08-implementation-plan.md`.

## Contract

The public API is whatever `src/index.ts` exports. Nothing else in this package may be
imported by another package. Shared types belong in `@arcward/core`; change them only in
a separate `contract` pull request.

## Writing a pass

Make `src/<feature>/pass.ts` that default-exports a `RenderPassFactory` (core
`render-pass.ts`); export `flag` to run it only behind `?flags=<flag>`. The core has
already cleared colour and depth: open your render pass with `loadOp: 'load'`, depth
`depth32float` with `depthCompare: 'greater'` (reversed Z), colour `rgba16float`. Bind the
frame uniforms (`FRAME_UNIFORMS_WGSL`) from `ctx.frameUniforms`; positions are relative
to the camera, which sits at the origin. Facing +s, +u is on the right, so front faces
wind clockwise (`frontFace: 'cw'`). GPU time is measured for you. Keep descriptors
and bind groups from frame to frame: `encode` should allocate nothing. See
`src/debug/pass.ts` and decision `2026-12-08-render-pass-conventions`.

Workbench: `packages/render/workbench/core.html` (served by `pnpm wb render` once the dev
server exists; until then `npx vite packages/render` and open `/workbench/core.html`).

## Test in under 30 seconds

```
pnpm test render
```

or, from this folder, `pnpm vitest run`.

## Budgets

See `@arcward/core` `budgets.ts` and plan sections 7 to 13. Record measurements in your
log file.

## Do not touch

Files outside this folder, except through the task that owns them. Root files and the
lock file change only in dependency pull requests.
