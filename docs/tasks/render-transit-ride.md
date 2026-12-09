---
id: render-transit-ride
title: "Compressed under-floor tube speed-lines, rim-lift spectacle & WCAG shadow-flicker pass"
milestone: M4
wave: 17
package: packages/render
owns:
  - packages/render/src/transit-ride/**
depends_on: [render-hifi-integration]
critical_path: false
size: M
design: [13-fast-travel.md, 24-streaming-and-lod.md, 30-accessibility.md]
---

## Goal

Visualize compressed `8–22 s` transit rides across the ring behind `?flags=transit` (`13-fast-travel.md`, `24-streaming-and-lod.md`): peripheral speed-lines radiating along the direction of travel, evacuated under-floor tube shimmer vs. high-altitude weightless rim-express arch glow (`0.00 g`), and WCAG 2.2 AA safe (`<= 2.5 Hz`, `<= 1.5 Hz` under `prefers-reduced-motion`) shadow-square day/night band flicker, running `0.00 ms` (0 draw calls) whenever idle.

## Consumes

- `FrameUniforms` (`FRAME_UNIFORMS_WGSL`), `PASS_ORDER`, `RenderPass`, `RenderPassFactory`, `RingSpec` from `@arcward/core`.
- M1.5 `HifiFrameContext` (`sharedColorPass`, `targets.internalWidth/Height`, reversed-Z `depthView`).
- Compressed ride telemetry matching `sim-transit` (`#1303` / `PR #1327`) (`phase`, `direction`, `isRimExpress`, `progress`, `visualSpeedMps`, `effectiveG`, `weightless`, `altitudeM`, `flicker.sunVisible`, `flicker.flickerHz`, `flicker.bandPhase`, `flicker.safePulseGain`).

## Produces

- `packages/render/src/transit-ride/types.ts`: `TRANSIT_RIDE_FLAG = 'transit'`, `TRANSIT_RIDE_PASS_ORDER`, `TRANSIT_WCAG_MAX_FLICKER_HZ = 2.5`, uniform layout, and zero-allocation `computeTransitRideUniformsInto` with idle fast-path skip and WCAG flicker clamping.
- `packages/render/src/transit-ride/transit-ride.wgsl`: Fullscreen triangle pass using `textureDimensions(depthTex, 0)`, peripheral radial speed streaks (leaving center sightline clear), tube shimmer vs. weightless rim-express glow, and safe shadow-square day/night band modulation.
- `packages/render/src/transit-ride/pass.ts`: Auto-discovered `RenderPassFactory` (`export const flag = 'transit'`, coalesced into `sharedColorPass` with `targets.internalWidth/Height` or standalone `loadOp: 'load'` pass with `try/finally` view clearing and `#initGen` cancellation).

## Steps

1. Unit tests (`transit-ride.test.ts`): verify idle skip (`0` draw calls), tube vs. rim weightless modes, WCAG `<= 2.5 Hz` (`<= 1.5 Hz` reduced motion) frequency/amplitude clamp, `sharedColorPass` dynres viewport sizing, `try/finally` cleanup, and `#initGen` async destruction.
2. WebGPU browser tests (`pass.browser.test.ts`): auto-discovery behind `?flags=transit`, idle zero-output verification, tube ride + weightless rim express rendering (`0` WebGPU errors, clear center viewport), coalesced `sharedColorPass` verification, and `measureBudget` timing.
3. Apple Metal 3 real-GPU check.

## Definition of done

- All Node and Chromium WebGPU tests pass (`0` raw `performance.now()`).
- `node tools/check/src/cli.ts`, `turbo typecheck lint --affected`, and `@arcward/web build` pass.
- Strictly scoped inside `packages/render/src/transit-ride/**`, `0` overlap with `packages/core`, `packages/render/src/index.ts`, or `sky-delighters/**`.

## Needs a real GPU

Run `vitest run --project chromium-isolated src/transit-ride/pass.browser.test.ts`:
- Compressed transit GPU pass stays `<= 0.30 ms` hero GPU (`<= 0.15 ms` laptop GPU) during active rides and `0.00 ms` (`0` draw calls) when stationary/idle.

## Out of scope

- Route topology generation (`worldgen-transit`, `#1262`), ride state/discovery runtime (`sim-transit`, `#1303`), and station selector/HUD dialog (`ui-transit-overlay`, `#1322`).
