---
id: mobile-quality-tier
title: "Pick render settings a phone can hold, and say so when WebGPU is missing"
milestone: mobile
wave: 5
package: apps/web
owns:
  - apps/web/src/quality.ts
  - apps/web/src/quality.test.ts
  - apps/web/src/mobile/quality/**
depends_on: [m1-integration, render-core, obs-client]
critical_path: true
size: S
design: [08-performance-and-observability.md, 24-streaming-and-lod.md, 34-rendering-pipeline.md]
---

## Goal

A phone opens Arcward and gets a frame rate it can hold without the player touching a
setting. Today the page starts at `high` on every device and only caps the pixel ratio.
Phones get a sensible start, a resolution that adapts, and a clear message when the
browser has no WebGPU.

## Consumes

`resolveQuality`, `effectiveDpr` and `scaledCanvasSize` in `apps/web/src/quality.ts`; the
`ready` message's adapter info and features; the `setQuality` and `resize` messages;
`FRAME_INTERVAL_METRIC` (`render.interval`) from `@arcward/core`; `?q=low|high`.

## Produces

- Start quality: `?q=` wins; otherwise a coarse-pointer device starts at `low`, others as
  now. The choice and its reason go to `obs` (`quality.start`).
- `createResolutionGovernor(opts)`: watches `render.interval` and steps the canvas scale
  between 0.5 and the DPR cap in steps of 0.1, down when the p95 over 2 seconds is above
  20 ms, up when it is under 14 ms for 5 seconds, never more than one step a second, never
  below 0.5x CSS pixels. Each step is one `resize` message and one `obs` event
  (`quality.scale`). Pure logic with an injected clock, so it is unit tested without a GPU.
- Phones only for now (coarse pointer, or flag `mobile-quality-tier`); `?scale=fixed`
  switches the governor off for benchmarks.
- No WebGPU, no adapter, or a lost device: a plain full-screen message naming the browser
  to use (Chrome on Android, version from the adapter check), with the link that was
  opened so it can be copied. Reported as `quality.unsupported`.

## Steps

1. Tests first: the start-quality table; the governor on recorded interval traces (steady
   60, steady 30, a 2-second spike, a slow thermal slide), asserting it settles, never
   oscillates more than once in 10 seconds, and respects the bounds; the unsupported
   message appears when `navigator.gpu` is absent.
2. The start rule, the governor, the message.
3. Flag `mobile-quality-tier`; check on the preview URL in device emulation with CPU
   throttling, and record the scale trace in the log.

## Definition of done

Tests pass; desktop behaviour unchanged without the flag; the bench scenes run with
`?scale=fixed` give the same numbers as before. Real-phone numbers come from
`bench-phone-report`.

## Out of scope

A settings screen (issue #300), per-pass quality switches for the M1.5 pipeline
(`render-hifi-integration` owns tiers; a `phone` tier there is a later contract request),
battery and thermal APIs.
