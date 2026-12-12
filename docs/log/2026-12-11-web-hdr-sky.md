# 2026-12-11: web-hdr-sky (#4894)

Claude Code (Fable 5.2), thread "Build the HDR sky". Last of the four W1 tasks
(`docs/design/42-hdr-sky.md`). Flag-only: `?flags=hdr-sky`. Not on by default (choice H1,
after Paul has looked at it on an HDR screen).

## What was built

- `apps/web/src/hdr-sky/detect.ts`: `watchDynamicRange(cb)`, `(dynamic-range: high)` with a
  change listener, so dragging the window to another screen switches the picture.
- `settings.ts`: the setting (Auto or Off, strength 1 to 4 in steps of 0.1, default 2.5),
  stored under `arcward.hdr-sky.v1` and registered in the save registry, and
  `hdrRequestFor`, the one place that decides what is asked for: Off wins, a standard
  screen is standard, Low quality is standard, strength 1 is standard.
- `boot.ts`: `attachHdrSky(app)` sends `outputRange` and `hdrHeadroom` on a `setQuality`
  message at start, on a screen change, on a setting change and after every quality change
  (the page's own quality message does not carry them). `holdStandard()` gives the standard
  picture to anything that records the canvas itself. Metric `web.hdr.capable` (1 or 0,
  once per session).
- `options-row.ts`: an "HDR sky" section in the Options drawer with Auto, Off, a strength
  slider and one status sentence. The drawer has no way to register a row, so the section
  is added to its dialog from here; the drawer's code is not edited.
- `flags/web-hdr-sky.ts` registers `hdr-sky`.
- `flags/hdr-test-pattern.ts` and `hdr-sky/test-pattern.ts`: `?flags=hdr-test-pattern`
  puts the test pattern from `render-hdr-output` over the game, on its own small canvas,
  because workbench pages are not on the deployed site.

## Captures

Photos and postcards are read back by the renderer (`captureFrame`), which always renders
the standard picture into a standard texture (`render-hdr-output`), and the tone map
ignores the strength on a standard output (`render-hdr-tonemap`, byte-identity test). So
they are the same bytes as with the flag off. Nothing in the page records the canvas with
`captureStream` today (`clip-capture` is not wired to anything; the postcard fallback is
off by default). When something does, it must call `hdrSkyOf(app)?.holdStandard()` first.

## Edits outside the task's `owns`

`apps/web/src/flags/hdr-test-pattern.ts` (second flag file), `save-registry/stores.ts`
(one entry, required for new storage), `packages/render/src/index.ts` (exports
`CanvasOutput` and `HdrTestPattern`), `README.md` (generated flags table).

## Checked

- Node: 14 tests (setting round-trips, Off wins over Auto, Low is always standard, screen
  changes, quality changes, holds, stop).
- Chromium: the row joins a drawer dialog, also one mounted later, and reports choices; the
  in-game test pattern draws, switches range and cleans up.
- The real page in headless Chromium with the HDR media query forced to match:
  `/r/amber-hollow?q=high&flags=hdr-sky,options-drawer` shows the row with "On", and
  `?flags=hdr-test-pattern` reports an extended `rgba16float` canvas; no errors in the
  collector. Not confirmed there: the worker's `render.output.range` gauge.

## By-eye checklist for Paul (needs an HDR screen, Chrome, HDR on in the system)

No agent can see HDR. Each line is a link path on the deployed site.

1. `/r/amber-hollow?flags=hdr-test-pattern` Extended: the bottom wedge shows seven steps,
   each brighter than the last, and the grey ramp above looks the same as with Standard.
   Standard: the wedge is one flat white. If the whole picture gets brighter or darker
   when switching, the encoding is wrong: stop here and say so.
2. `/r/amber-hollow?flags=hdr-sky,options-drawer` at local noon, looking at the star: the
   disc is clearly brighter than a white HUD label; the land and sky around it look the
   same as without the flag.
3. The same link at night, looking along the arch: the lit arch stands out against the
   sky; no banding in the sky; no colour shift in the arch.
4. The end of an eclipse (a shadow square passing): the returning light does not pop.
5. Options, HDR sky: Off returns the normal picture at once; the slider from 1 to 4 goes
   from no change to very bright with no jumps; Low quality is the normal picture.
6. Take a photo or postcard with HDR on: it looks like the normal picture.

## Not done

- Timings on a real GPU (`needs-gpu-check`, with #4893).
- Lightning does not tell the highlight gain when it fires (#5000).
