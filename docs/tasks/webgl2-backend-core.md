---
id: webgl2-backend-core
title: "Create @arcward/render-webgl2 package scaffold, GL2 context, FrameUniforms UBO, camera, and worker loop"
milestone: non-webgpu-mobile-fallback
wave: 62
package: packages/render-webgl2
owns:
  - packages/render-webgl2/package.json
  - packages/render-webgl2/tsconfig.json
  - packages/render-webgl2/vitest.config.ts
  - packages/render-webgl2/src/index.ts
  - packages/render-webgl2/src/worker.ts
  - packages/render-webgl2/src/worker.test.ts
  - packages/render-webgl2/src/context/**
  - packages/render-webgl2/src/frame/**
depends_on: [contract-webgl2-backend]
critical_path: true
size: M
design: [78-non-webgpu-mobile-fallback.md, 04-rendering.md, 14-threads-and-workers.md, 32-telemetry-privacy.md]
---

## Goal

Establish the isolated sibling workspace package `@arcward/render-webgl2` (layer 6) with raw
WebGL2 context creation on `OffscreenCanvas`, `webglcontextlost`/`webglcontextrestored`
handling, a `FrameUniforms` `std140` UBO uploader, a standard-Z WebGL2 camera, a 30 fps
mobile frame-pacing loop, pass registry hooks compatible with `linkWorldgen`, and a
`startWebGl2RenderWorker` entry matching `@arcward/render`'s `WorkerScope` protocol.

Ratified by Paul Kinlan on 2026-12-20 (`docs/decisions/2026-12-19-non-webgpu-mobile-fallback.md`,
Option A); ready for implementation once `contract-webgl2-backend` lands.

## Consumes

- `@arcward/core` (`MainToRender`, `RenderToMain`, `RenderInit`, `FrameUniformValues`,
  `writeFrameUniforms`, `FRAME_UNIFORMS_BYTES`, `FRAME_UNIFORM_OFFSETS`, `WebGl2Budgets`,
  `RENDER_BACKEND_EVENT`, `WorkerScope`)
- `@arcward/transport` (`SnapshotReader`)
- `@arcward/obs` (`initObs`, `installWorkerErrorHooks`, `obs`, `flushObs`)
- `@arcward/light` (`lightUniforms`)

## Produces

Exported from `@arcward/render-webgl2`:

- `startWebGl2RenderWorker(scope: WorkerScope, hooks?: WebGl2WorkerHooks): WebGl2RenderWorker`
- `WebGl2Renderer` managing `WebGL2RenderingContext`, capped backing resolution
  (`dpr <= 1.25`, `pixels <= 518_400`), `FrameUniforms` UBO at binding `0`, draw-call counter,
  VRAM estimator (`<= 32 MB`), and ordered `WebGl2Pass[]` execution
- `WebGl2Pass` interface (`name`, `order`, `init(ctx)`, `resize(w, h)`, `setRing(spec)`,
  `draw(frame)`, `onContextLost()`, `onContextRestored(ctx)`, `destroy()`)
- `webgl2ViewProjection(yaw, pitch, fovY, aspect, nearM, farM, out)` (standard NDC Z `[-1, 1]`,
  clockwise front-face convention matching `2026-12-08-render-pass-conventions`)
- `FRAME_UNIFORMS_GLSL` (`#version 300 es` `layout(std140) uniform FrameUniforms` block verified
  against `FRAME_UNIFORM_OFFSETS`)
- `compileProgram(gl, vertSrc, fragSrc)` with explicit shader/link error reporting and leak-free
  cleanup
- Coarse privacy-safe `classifyGlVendorGroup(gl)` helper (never emits raw
  `UNMASKED_RENDERER_WEBGL` strings to `obs`)

## Steps

1. Scaffold `packages/render-webgl2` at layer 6 (`"exports": { ".": "./src/index.ts" }`,
   `"sideEffects": false`), depending ONLY on layers 0–5 (never `@arcward/render` or
   `@arcward/worldgen`). Verify `tools/check` layer and export checks pass.
2. Implement and unit-test `webgl2ViewProjection`, `FRAME_UNIFORMS_GLSL` offset parity with
   `FRAME_UNIFORM_OFFSETS`, `classifyGlVendorGroup` privacy scrubbing, and backing-resolution
   clamping (`<= 518_400` px, `dpr <= 1.25`).
3. Implement `WebGl2Context` (`offscreen.getContext('webgl2', { antialias: false, alpha: false,
   depth: true, stencil: false, powerPreference: 'low-power', preserveDrawingBuffer: false })`),
   shader/program compiler, `FrameUniforms` UBO uploader, VRAM tracker, and context-loss
   lifecycle (`webglcontextlost` -> pause loop + drop handles; `webglcontextrestored` -> rebuild).
4. Implement `WebGl2Renderer` and `startWebGl2RenderWorker` supporting `init`, `resize`,
   `setRing`, `setQuality` (locked to WebGL2 mobile tier), `captureFrame` (`gl.readPixels`
   one-shot), `snapshot`, and graceful `stopAsync()`. Return `null` cleanly for unsupported
   `probeShaderDebug` / `captureForSidekick` / `captureSidekickBuild`.
5. Add Chromium/SwiftShader browser test verifying `OffscreenCanvas` WebGL2 init, clear frame
   render, `firstFrame` + `ready` (`backend: 'webgl2'`) messages, zero `gl.getError()`, and
   clean teardown.

## Definition of done

- `packages/render-webgl2` passes `pnpm check` (layer check, typecheck, lint, Node tests,
  Chromium browser tests).
- `FrameUniforms` GLSL `std140` layout parity verified by automated unit test.
- Privacy unit test asserts raw `UNMASKED_VENDOR_WEBGL` / `UNMASKED_RENDERER_WEBGL` never
  reach `obs`.
- Zero optional WebGL2 extensions required; zero third-party rendering libraries added.
- Pure worker/renderer library; visible page wiring happens in `webgl2-web-fallback-wiring`.

## Needs a real GPU

- Verify `OffscreenCanvas` WebGL2 context creation and `webglcontextlost` recovery on
  real Android Chrome (Adreno, Mali, Xclipse) during `webgl2-web-fallback-wiring` sign-off.

## Out of scope

- Sky/arch and terrain passes (`webgl2-terrain-sky`).
- Water and building/prop passes (`webgl2-props-water`).
- `apps/web` fallback trigger and HUD badge (`webgl2-web-fallback-wiring`).
