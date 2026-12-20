---
id: contract-webgl2-backend
title: "Additive core types for renderer backend selection and fallback telemetry"
milestone: non-webgpu-mobile-fallback
wave: 61
package: packages/core
owns:
  - packages/core/src/render-backend/**
  - packages/core/src/messages.ts
  - packages/core/src/messages.test.ts
  - packages/core/src/metric-names.ts
  - packages/core/src/metric-names.test.ts
  - packages/core/src/index.ts
depends_on: []
critical_path: true
size: S
design: [78-non-webgpu-mobile-fallback.md, 14-threads-and-workers.md, 32-telemetry-privacy.md]
---

## Goal

Define the additive `@arcward/core` protocol fields, backend capability enums, and privacy-safe
telemetry constants needed so `@arcward/render-webgl2` and `apps/web` can negotiate WebGPU vs.
WebGL2 rendering without breaking any existing `MainToRender` or `RenderToMain` consumer.

Ratified by Paul Kinlan on 2026-12-20 (`docs/decisions/2026-12-19-non-webgpu-mobile-fallback.md`,
Option A); ready for implementation behind `?flags=webgl2-fallback`.

## Consumes

- `packages/core/src/messages.ts` (`RenderInit`, `RenderToMain`, `PROTOCOL_VERSION`)
- `packages/core/src/metric-names.ts`

## Produces

Exported from `@arcward/core`:

- `RenderBackendPreference = 'auto' | 'webgpu' | 'webgl2'`
- `ActiveRenderBackend = 'webgpu' | 'webgl2' | 'none'`
- `RenderFallbackReason = 'forced' | 'no-webgpu' | 'worker-unavailable' | 'no-adapter' | 'adapter-request' | 'device-create' | 'canvas-context' | 'device-lost' | 'webgl2-unavailable'`
- `WebGl2Budgets` constants (`targetFps: 30`, `maxDpr: 1.25`, `maxPixels: 518_400`, `maxDrawCalls: 80`, `maxVramMb: 32`, `maxTileSlots: 64`, `maxPropInstances: 1024`, `nearM: 0.25`, `farM: 65_536`)
- Runtime type guards: `isRenderBackendPreference`, `isActiveRenderBackend`, `isRenderFallbackReason`, `parseRendererOverride`
- Additive optional fields:
  - `RenderInit.backend?: RenderBackendPreference` (omitted defaults to `'webgpu'`)
  - `RenderToMain` (`'ready'`): `backend?: ActiveRenderBackend`, `fallbackReason?: RenderFallbackReason`
- `RENDER_BACKEND_EVENT = 'render.backend'` in `metric-names.ts`

## Steps

1. Write `packages/core/src/render-backend/index.ts` and unit tests first covering every type
   guard, budget constant, and `?renderer=webgl2|webgpu` query parser (rejecting invalid strings).
2. Add the optional `backend` field to `RenderInit` and optional `backend` / `fallbackReason`
   fields to `RenderToMain` (`'ready'`) in `packages/core/src/messages.ts` — strictly additive.
3. Register `RENDER_BACKEND_EVENT = 'render.backend'` in `packages/core/src/metric-names.ts`
   and export `render-backend` from `packages/core/src/index.ts`.
4. Label the PR `contract` and verify full-workspace `pnpm check`.

## Definition of done

- Strictly additive change (existing `packages/render` and `apps/web` compile without edits).
- Unit tests cover all type guards, invalid/malformed inputs, and budget constants.
- `pnpm check` passes across the workspace.
- Pure contract library with no visible page effect yet (noted in the session log).

## Out of scope

- Any WebGL2 rendering code (`webgl2-backend-core`, `webgl2-terrain-sky`, `webgl2-props-water`).
- Any `apps/web` fallback boot or UI changes (`webgl2-web-fallback-wiring`).
