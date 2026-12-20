---
id: webgl2-web-fallback-wiring
title: "Wire lazy WebGL2 fallback boot, capability triggers, honest HUD badge, and 0 KB WebGPU bundle guard"
milestone: non-webgpu-mobile-fallback
wave: 64
package: apps/web
owns:
  - apps/web/src/workers/render-webgl2-boot.ts
  - apps/web/src/webgl2-fallback/**
  - apps/web/src/flags/webgl2-fallback.ts
  - apps/web/src/workers/render.ts
  - apps/web/src/app.ts
  - apps/web/dev/rolldown-chunks.ts
depends_on: [webgl2-terrain-sky, webgl2-props-water]
critical_path: true
size: M
design: [78-non-webgpu-mobile-fallback.md, 30-accessibility.md, 32-telemetry-privacy.md, 67-ui-house-style.md]
---

## Goal

Connect `@arcward/render-webgl2` into `apps/web` behind `?flags=webgl2-fallback` (and explicit
`?renderer=webgl2` / `?renderer=webgpu` overrides) with a strict `0 B` bundle-isolation
guarantee for WebGPU users, automatic pre-context fallback when WebGPU has no adapter/device,
clean DOM `<canvas>` replacement for post-context `device-lost`, an accessible `Compatibility 3D`
HUD badge, and privacy-safe `render.backend` telemetry.

Ratified by Paul Kinlan on 2026-12-20 (`docs/decisions/2026-12-19-non-webgpu-mobile-fallback.md`,
Option A); ready for implementation once `webgl2-terrain-sky` and `webgl2-props-water` land.

## Consumes

- `@arcward/core` (`RenderBackendPreference`, `ActiveRenderBackend`, `RenderFallbackReason`,
  `parseRendererOverride`, `RENDER_BACKEND_EVENT`)
- `@arcward/render-webgl2` (`startWebGl2RenderWorker`, `WebGl2SkyPass`, `WebGl2TerrainPass`,
  `WebGl2WaterPass`, `WebGl2PropsPass`) — dynamically imported ONLY inside
  `apps/web/src/workers/render-webgl2-boot.ts`
- `apps/web/src/integration/worldgen-link.ts` (`linkWorldgen`)
- `apps/web/src/building/render-bridge.ts` (`attachBuildingRenderBridge`)
- `apps/web/src/gpu-help/` and `apps/web/src/mobile/quality/unsupported.ts` (last-resort
  fallback if both WebGPU and WebGL2 fail)

## Produces

- `apps/web/src/workers/render-webgl2-boot.ts`: lazy dynamic worker bootstrap wiring
  `linkWorldgen` + `attachBuildingRenderBridge` into `startWebGl2RenderWorker` with the 4
  passes (`Sky`, `Terrain`, `Water`, `Props`).
- `apps/web/src/workers/render.ts` update: inspects `RenderInit.backend`; on `'webgl2'` loads
  `render-webgl2-boot.ts` directly; on `'auto'` catches pre-context WebGPU failure
  (`NoWebGpuError` / `requestDevice` failure before `offscreen.getContext('webgpu')`) and boots
  `render-webgl2-boot.ts` on the same untouched `OffscreenCanvas`.
- `apps/web/src/app.ts` update:
  - Allows boot to continue when `!navigator.gpu` if `webgl2-fallback` (or `?renderer=webgl2`)
    is enabled, passing `backend: 'webgl2'`.
  - Handles post-context `device-lost` cleanly (replacing `<canvas>` or offering one-tap
    `"Continue in Compatibility 3D (WebGL2)"` so HTML canvas context exclusivity is never violated).
  - Emits one privacy-safe `obs.event('render.backend', ...)` per session.
- `apps/web/src/webgl2-fallback/badge.ts`: WCAG 2.2 AA accessible, zero-`innerHTML`
  `Compatibility 3D` status pill using `--aw-*` tokens, `>= 44×44 px` target,
  `forced-colors: active` support, one-time `aria-live="polite"` announcement, and disclosure
  explaining reduced features + link to `/help/webgpu.html`.
- `apps/web/src/flags/webgl2-fallback.ts`: reversible feature flag (default OFF until hardware
  sign-off).
- `apps/web/dev/rolldown-chunks.ts`: isolates `packages/render-webgl2/src/**` into its own lazy
  `render-webgl2` chunk group with zero overlap into `boot-shell`, `render-boot`,
  `render-core-shared`, or `render-shared`.

## Steps

1. Add `apps/web/src/workers/render-webgl2-boot.ts` and `apps/web/dev/rolldown-chunks.ts` chunk
   group; write a build/chunk-manifest test asserting `0 B` of `@arcward/render-webgl2` appears
   in `boot-shell`, `render-boot`, `render-core-shared`, or `render-shared`, and total WebGL2
   lazy chunk size is `<= 45 KiB` gzipped.
2. Wire capability detection and pre-context / post-context fallback paths in
   `apps/web/src/workers/render.ts` and `apps/web/src/app.ts` with unit tests covering all
   6 trigger cases (`forced`, `no-webgpu`, `no-adapter`, `device-create`, post-context
   `device-lost`, and double failure degrading to `#7282` help panel).
3. Implement `apps/web/src/webgl2-fallback/badge.ts` and `apps/web/src/flags/webgl2-fallback.ts`
   with DOM/accessibility unit tests (zero `innerHTML`, focus/keyboard support, `aria-live`,
   `forced-colors`, Options quality-picker lock wording).
4. Add Playwright/SwiftShader end-to-end browser tests:
   - Mock `navigator.gpu.requestAdapter = () => Promise.resolve(null)` with
     `?flags=webgl2-fallback`: verify automatic WebGL2 boot, `firstFrame` resolves, non-blank
     canvas, `Compatibility 3D` badge visible, and WASD/touch movement updates the frame.
   - Normal WebGPU boot (without flag): verify zero WebGL2 chunk network requests.
5. Verify on preview URL behind `?flags=webgl2-fallback` and `?renderer=webgl2`.

## Definition of done

- `pnpm check` passes across the workspace (including `apps/web` build, bundle-isolation guard,
  Node tests, and Chromium browser tests).
- Bundle audit proves `0 B` added to WebGPU initial/worker chunks and `<= 45 KiB` gz for the
  lazy WebGL2 chunk.
- End-to-end browser test proves adapter-null auto-fallback boots playable 3D traversal with
  badge and privacy-safe `render.backend` telemetry.
- Preview URL checked with `?flags=webgl2-fallback&renderer=webgl2`.

## Needs a real GPU

- Real-device sign-off matrix (`docs/design/78-non-webgpu-mobile-fallback.md` §3.9):
  - Paul's Samsung Galaxy Android Chrome 159 (`requestAdapter() === null`): auto-fallback works,
    `>= 30 fps`, `< 32 MB` VRAM, touch walk/fly + arch + terrain + water + building visible.
  - Snapdragon/Adreno Android 12+ Chrome: WebGPU unaffected (`0 B` WebGL2 loaded); manual
    `?renderer=webgl2` runs at `>= 30 fps`.
  - Arm Mali / older Android Chrome & Samsung Internet: auto-fallback or graceful `#7282`
    degradation verified.

## Out of scope

- Flipping `webgl2-fallback` on by default on `main` (separate small PR after real-Android
  hardware sign-off).
- Expanding 2D Canvas preview (`apps/web/src/fallback/`) beyond existing `#7282` fallback link.
