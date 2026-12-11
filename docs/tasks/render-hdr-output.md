---
id: render-hdr-output
title: "Configure the canvas for extended range, with read-back, fallback and a live switch"
milestone: ideas
wave: 27
package: packages/render
owns:
  - packages/render/src/frame/output.ts
  - packages/render/src/hdr/**
  - packages/render/workbench/hdr.html
depends_on: [contract-hdr-output]
critical_path: false
size: M
design: [42-hdr-sky.md]
---

## Goal

When asked for `extended` output, the canvas is a 16-bit float, Display P3, extended tone mapping canvas. When the browser or screen cannot do it, or the request is `standard`, it is exactly today's canvas. Switching between the two while running does not lose a frame.

Idea W1 (HDR sky). Flag-only (`?flags=hdr-sky`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

`OutputRange` from `contract-hdr-output`; `CanvasOutput` and `Output` in `packages/render/src/frame/output.ts`; the tone map pipeline's output format handling in `packages/render/src/post/`.

## Produces

- `CanvasOutput` takes an `outputRange` and configures `format: 'rgba16float'`, `colorSpace: 'display-p3'`, `toneMapping: { mode: 'extended' }` for `extended`; reads the configuration back and reports `effectiveRange`.
- `setOutputRange(range)` reconfigures at a frame boundary and rebuilds only the final pipeline.
- `packages/render/src/hdr/encode.wgsl`: linear sRGB to the canvas encoding, extended above 1, with its unit tests.
- Workbench page `hdr.html`: a test pattern (grey ramp to 4 times white, colour patches, a 1 to 4 times step wedge) with a standard/extended toggle.
- Metric `render.output.range` (0 standard, 1 extended) through `@arcward/obs`.

## Steps

1. Read the current WebGPU specification text for canvas `colorSpace` and `toneMapping`, and the Chrome 129 note. Record in the log exactly how float values above 1 are interpreted.
2. Tests first: `standard` produces a byte-identical configuration call to today's; a mock context that drops `toneMapping` leads to `effectiveRange === 'standard'`; the texture output used by tests and benches never changes.
3. Encoding function and tests against reference values.
4. The live switch, with a browser test that toggles ten times with no device error.
5. The workbench page.

## Definition of done

Tests pass; no change to any bench baseline; the workbench page runs on the preview URL. **Needs a real GPU and an HDR screen:** the step wedge shows distinct steps above white with the toggle on and clips at white with it off. Agents cannot check this: add the `needs-gpu-check` label and list it for Paul.

## Out of scope

The highlight gain (`render-hdr-tonemap`); detection and settings (`web-hdr-sky`).
