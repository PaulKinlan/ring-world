---
id: render-hdr-tonemap
title: "Highlight gain in the tone map, with the flash and area limits"
milestone: ideas
wave: 27
package: packages/render
owns:
  - packages/render/src/post/tonemap.wgsl
  - packages/render/src/post/tonemap.ts
  - packages/render/src/post/hdr-gain.ts
  - packages/render/src/post/hdr-gain.test.ts
depends_on: [contract-hdr-output, render-hdr-output]
critical_path: false
size: M
design: [42-hdr-sky.md]
---

## Goal

Highlights far above scene white are multiplied up to the headroom `H`; everything else is today's picture. With `H = 1` or the override off, the output is byte-identical to today.

Idea W1 (HDR sky). Flag-only (`?flags=hdr-sky`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The tone map shader and its overrides (`TM_*`); the exposure histogram in `packages/render/src/post/exposure.ts`; the flash limiter described in designs 30 and 34 as it exists in the post pass; `hdrHeadroom`; the encoding from `render-hdr-output`.

## Produces

- Override `TM_HDR` (default false) and the gain from design 42: `gain = 1 + (H - 1) * smoothstep(1, 4, log2(L)) * areaLimit * flashLimit`.
- `hdrGainState(histogram, flashActive, dt)` in `hdr-gain.ts`: the CPU side of `areaLimit` and `flashLimit`, rate limited, pure and unit tested.
- Timings for the post pass with and without `TM_HDR` at 1440p.

## Steps

1. Tests first: with `TM_HDR` false, and with it true and `H = 1`, the reference frames match today's bytes; gain is 1 below one stop over white; gain never exceeds `H`; gain is 1 while the flash limiter is active; `areaLimit` reaches 0 when a tenth of the frame is boosted.
2. The shader change behind the override.
3. The limits.
4. Run the flash test scene with HDR on and record the measured flash rate and peak.
5. Measure cost on the bench harness.

## Definition of done

Tests pass; standard baselines unchanged; cost is within 0.2 ms hero and 0.3 ms laptop or the log says which quality levels stay standard. **Needs a real GPU and an HDR screen:** star at noon, lit arch at night and the end of an eclipse look right with no banding and no hue shift.

## Out of scope

Wide-gamut palettes (choice H4); HDR captures (choice H3).
