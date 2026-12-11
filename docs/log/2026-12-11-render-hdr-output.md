# 2026-12-11: render-hdr-output (#4892)

Claude Code (Fable 5.2), thread "Build the HDR sky". Second of the four W1 tasks
(`docs/design/42-hdr-sky.md`). Pull request 4977. Nothing asks for the extended canvas yet
(that is `web-hdr-sky`), so the game is unchanged.

## How values above 1 are read (step 1)

Read on 2026-12-11: the WebGPU editor's draft (gpuweb.github.io/gpuweb, sections "Color
Spaces and Encoding", `GPUCanvasConfiguration` and `getConfiguration()`), and the Chrome
129 note.

- A canvas texture holds values **encoded in the canvas `colorSpace`**, whatever the
  format. The spec: each predefined colour space "is defined over an extended range, as
  defined by the referenced CSS definitions, to represent color values outside of its
  space (in both chrominance and luminance)". So on an `rgba16float`, `display-p3` canvas
  the numbers are Display P3 primaries through the sRGB transfer curve, and a value above
  1 is that same curve continued past white. It is not linear light. 1.0 is standard
  white; a highlight H times brighter in linear light is written as
  `1.055 * H^(1/2.4) - 0.055` (4 times white is 1.825).
- `toneMapping` defaults to `{ mode: 'standard' }`, which keeps the picture inside the
  screen's standard range. `{ mode: 'extended' }` lets it use the screen's headroom.
- Detection: the spec says a browser that does not implement tone mapping leaves the
  member out of `GPUCanvasConfiguration`, "to make feature detection possible using
  `getConfiguration()`". So the code configures, reads back, and trusts only what it reads.
- The Chrome 129 note shows `format: "rgba16float"` with `toneMapping: { mode: "extended" }`
  and says the default "restricts content to the SDR range of the screen".

## What was built

- `packages/render/src/frame/output.ts`: `CanvasOutput` takes an `outputRange` (default
  `standard`), has `effectiveRange`, `requestedRange`, `standardFormat` and
  `setOutputRange(range)`, which returns true when the format changed. `format` is now a
  getter. If extended is refused once (configure throws, or the read-back does not show
  it), it is not tried again on that canvas. `Output` gained `effectiveRange`;
  `TextureOutput` is always `standard`.
- `packages/render/src/hdr/canvas-config.ts`: the two configure() arguments and the
  read-back. For `standard` the object is, key for key, the one passed before this task.
- `packages/render/src/hdr/encode.wgsl` and `encode.ts`: linear sRGB to the extended canvas
  (`hdrLinearSrgbToDisplayP3`, `hdrEncodeExtended`, `hdrEncodeCanvas`) with a CPU reference.
- `packages/render/src/hdr/test-pattern.ts`: grey ramp to 4 times white, six colours at
  1 and 2.5 times white, and a seven-step wedge from 1 to 4 times white.
- `packages/render/src/hdr/workbench.ts`, `workbench/hdr.html` and `workbench/hdr.ts`: the
  pattern with a Standard / Extended toggle (H or space) and a read-out of what the screen
  reports, what was asked for and what the canvas is.
- `packages/render/src/hdr/range.ts`: `outputRangeFor`, Low is never HDR.
- Metric `render.output.range` (gauge, 0 standard, 1 extended), set whenever the canvas
  is configured.

## Outside the task's `owns`, and why

The task says `setOutputRange` "reconfigures at a frame boundary and rebuilds only the
final pipeline", which cannot be done from `output.ts` alone. Small edits, all inert until
something asks for `extended`:

- `packages/render/src/frame/renderer.ts`: option `outputRange`, `setOutputRange()`,
  `outputRange` and `requestedOutputRange` getters. The switch happens in one place, at
  the top of `frame()`. Extended is only used when a post pass is present, because the M1
  fallback tone map writes the standard encoding only. `ctx.outputFormat` is now the
  output's own format, so the post pass picks its pipeline for the canvas as it is (it
  already keeps one pipeline per output format: that is the "only the final pipeline").
  `captureOneShot` always uses the standard format, so photos and postcards stay standard
  (choice H3) even while the canvas is extended.
- `packages/render/src/worker.ts`: `init` and `setQuality` pass `outputRange` on, through
  `outputRangeFor`.
- `packages/render/workbench/hdr.ts`: a three-line entry next to the page (see "Found").
- `packages/render/workbench/index.html` and `src/workbench-index.test.ts`: a card for the
  page and the counts the test pins (34 to 35 pages), because that test fails for any new
  workbench page that is not in the hand-kept index.

## Tests (written first for output, encoding and pattern)

- `src/hdr/output.test.ts`: standard configure call is identical to before; extended call;
  fallback when the browser drops `toneMapping`, has no `getConfiguration`, or refuses the
  format; ten switches; `TextureOutput` never changes.
- `src/hdr/encode.test.ts`: the matrix against one derived from the chromaticities, the
  curve against reference values below and above white, WGSL numbers equal the reference.
- `src/hdr/test-pattern.test.ts`, `src/hdr/range.test.ts`.
- `src/hdr/output.browser.test.ts` (WebGPU): the shader's output in an `rgba16float`
  texture matches the CPU reference at over 300 pixels (4 times white reads back as 1.82);
  a standard target clips every wedge step to 255; a real canvas is switched ten times
  with no device error and one pipeline per range.
- `src/hdr/renderer.browser.test.ts` (WebGPU): the renderer switches a canvas ten times
  with no GPU error and hands the post pass the right format each time; a capture taken
  while extended is 8-bit and clipped at white; no post pass means standard; a texture
  output is always standard.
- In this container headless Chromium keeps the extended configuration, so the live
  switch tests really exercise both ranges ("ranges seen extended, standard").
- All 28 new tests pass, and the existing frame, worker and post tests pass, except
  `frame/hifi.browser.test.ts`, which fails the same way on `main` (#4976).

## The check

`pnpm check` runs the whole render browser suite for this change (about 11 minutes here on
a software GPU). Under that load 10 browser test files failed on the first run, most on
timeouts. Re-run by themselves, 7 of the 10 pass; the 3 that still fail are
`terrain/ocean-seam`, `frame/hifi` and `waterfalls/pass`, which fail the same way on a
clean `main` (#4976). The final result is in the pull request's check comment.

## Seen running

`pnpm dev`, `http://localhost:5173/wb/render/hdr.html` in headless Chromium: starts
extended (`rgba16float`), toggles four times with no error, read-out correct. On this
standard screen everything above white is white, as it should be.

## Needs a real GPU and an HDR screen (for Paul; label `needs-gpu-check`)

Open the workbench page on an HDR screen:

1. With **Extended** on, the bottom band shows seven steps that differ from each other
   and are brighter than the white patch in the panel text.
2. With **Standard** on, the bottom band is one flat white.
3. The colours in the lower patch row are brighter versions of the upper row, not a
   different hue.

No agent can see this. Workbench pages are served by the dev server only, not by the
deployed preview, so the task's "runs on the preview URL" cannot hold as written;
`web-hdr-sky` will make the pattern reachable in the deployed game behind a flag so the
check is a link.

## Found

- #4982: workbench pages that import `../src/...` do not load under `/wb/` in `pnpm dev`.
  Worked round here with `workbench/hdr.ts`.
- #4976 (filed during the previous task): three render browser test files fail on `main`
  in cloud containers.

## Not done here

- The tone map does not write the extended encoding yet: `render-hdr-tonemap` (#4893).
  Until then an extended canvas would show the standard picture slightly over-saturated
  (sRGB values read as P3). Nothing can ask for extended before `web-hdr-sky`.
- Bench baselines: no baseline changes, because the texture output and the standard
  canvas path are byte for byte what they were.
