---
id: feat-photo-mode-timelapse
title: "Cinematic Photo & Ring-Day Timelapse Mode (?flags=photo-mode)"
milestone: M2
wave: 25
package: apps/web
owns:
  - apps/web/src/photo-mode/**
  - apps/web/src/flags/photo-mode*
  - packages/ui/src/panels/photo-mode/**
  - packages/ui/src/index.ts
depends_on:
  - render-core
  - render-post
  - web-postcard-og
critical_path: false
size: M
design:
  - 02-star-and-day-night.md
  - 07-world-addresses.md
  - 08-performance-and-observability.md
  - 30-accessibility.md
  - 33-visual-target.md
  - 34-rendering-pipeline.md
---

## Goal

Add an optional, zero-overhead **Cinematic Photo & Ring-Day Timelapse Mode** behind `?flags=photo-mode` (`PHOTO_MODE_FLAG = 'photo-mode'`). Lets players toggle a clean framing overlay (`Shift+P` or Flag Hub action), pause/scrub solar day-fraction (`?t=` / eclipse shadow phase) smoothly to watch ring-arch illumination, shadow squares, and terminator weather sweep across the cylinder, adjust camera roll/FOV/orbit offsets safely inside render camera overrides, hide all HUD chrome cleanly (reusing `.aw-clean`), and export a **Ring-Address Postcard** PNG (`Renderer.captureOneShot` / offscreen worker `captureFrame`) stamped safely in 2D `<canvas>` with the sector name, coordinates, and canonical `/r/...` share link (`0` `innerHTML`, `0` telemetry leaks).

## Consumes

- From `@arcward/core` (read-only): `FRAME_UNIFORMS_WGSL`, `MainToSim` (`setTimeSpeed`), `MainToRender` (`captureFrame`), `WorldAddress`, `formatWorldAddress`.
- From `@arcward/web`:
  - `apps/web/src/world.ts` (`timeForT`, `tAt`, `addressFromView`, `sectorOf`) & `apps/web/src/keyboard-guards.ts` (`hasOpenModalDialog`, `isEditableKeyTarget`, `shouldIgnoreKeyEvent`).
  - `apps/web/src/workers/render.ts` (`captureOneShot` / `captureFrame` IPC bridge) & `apps/web/src/workers/sim.ts` (`setTimeSpeed` bridge).
- From `@arcward/ui`: shared design tokens, modal/scrim accessibility patterns (`[aria-modal="true"]:not([hidden])`), and clean-view toggle conventions.

## Produces

- `packages/ui/src/panels/photo-mode/{index,photo-mode.css,types}.ts` & additive exports in `packages/ui/src/index.ts`:
  - Keyboard-accessible Photo Mode drawer (`role="region"`, ARIA labels, `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`, `0` `innerHTML`) with:
    - Ring-Day time scrubber (`0.00..1.00` solar fraction + optional slow timelapse playback `0x..120x` clamped gently to avoid strobing `<= 3 Hz`).
    - Framing controls (FOV slider, horizon roll clamp, rule-of-thirds viewfinder grid toggle, `.aw-clean` HUD-hide toggle).
    - **Export Postcard** action emitting a clean DOM custom event.
- `apps/web/src/photo-mode/{postcard,controller,boot}.ts` & `apps/web/src/flags/photo-mode.ts`:
  - Safe offscreen `captureFrame` + Canvas 2D postcard compositor drawing the ring sector title & canonical URL cleanly via `ctx.fillText(...)` (never SVG `<foreignObject>`/`innerHTML`, clean `Blob` download + clipboard copy feedback via `aria-live="polite"`).
  - Full `KeyboardGuard` adherence (`Shift+P` ignored when `shouldIgnoreKeyEvent` / `[aria-modal="true"]:not([hidden])` / `isComposing` / `composedPath()[0]` editable control) and clean teardown restoring original sim time-speed and FOV on disable/unmount.
- Tests (`0` raw `performance.now()`): Node tests for postcard metadata clamping, time-scrubber fraction wrap (`floorMod`), keyboard guard edge cases (`#5106`), timelapse flash-safety clamping, and UI panel mount/unmount browser smoke test.

## Steps

1. Write failing unit tests for solar-fraction scrubber math, timelapse cadence bounds, and `Shift+P` keyboard guards (`#5106`).
2. Build `packages/ui/src/panels/photo-mode/` using safe DOM APIs (`textContent`, `createElement`, `0` `innerHTML`) with reduced-motion and forced-colors support.
3. Implement `apps/web/src/photo-mode/{postcard,controller,boot}.ts` wiring `setTimeSpeed`, view camera overrides, `captureFrame` postcard rendering, and clean `dispose()`.
4. Register `?flags=photo-mode` in `apps/web/src/flags/photo-mode.ts` (`0` main-bundle cost when off).
5. Run `@arcward/ui` & `@arcward/web` Node tests, Chromium UI mount test, `biome check`, `tsc --noEmit`, `node tools/check/src/cli.ts`, and `@arcward/web build`.

## Definition of done

- Enabling `?flags=photo-mode` allows toggling Photo Mode (`Shift+P`), scrubbing day/night & timelapse smoothly, toggling viewfinder guides cleanly, and downloading/copying a stamped Ring-Address Postcard image without errors.
- Absent `?flags=photo-mode`, `0` UI/controller code is loaded or executed.
- All UI follows `#5106` rules (`[aria-modal="true"]:not([hidden])`, `isComposing`, Shadow DOM `composedPath()[0]`, `0` `innerHTML`), `0` raw `performance.now()` in tests, `node tools/check/src/cli.ts` and `@arcward/web build` pass cleanly.

## Needs a real GPU

- Capture one full-resolution `1440p` Photo Mode screenshot + stamped Ring-Address Postcard artifact on Apple Metal 3 confirming bloom/tonemap (`PostPass`) match onscreen exposure cleanly and `captureFrame` does not drop the swapchain loop.

## Out of scope

- Modifying `PostPass` WGSL tone-mapping shaders (`render-post` owns those).
- Server-side OG image rendering endpoints (`web-postcard-og` owns `apps/collector` routes).
