# 2026-12-12 render-season-look (#5207)

Claude Code (Opus 5.5), thread "Show the seasons on the land".

## What I did

- `Renderer.setSeasonLook(look | null)` and `renderer.seasonLook`: sanitised with core's
  `sanitizeSeasonLook` into one held object (no allocation), written into `frame.season` /
  `frame.seasonExtra` every frame through `UniformInputs.season`. `null` is neutral.
- `FrameUniformWriter` writes `UniformInputs.season` (default `NEUTRAL_SEASON_LOOK`).
  Comments now say 560 bytes.
- `packages/render/src/season-look/`: `SEASON_LOOK_WGSL` with `seasonLeaf()`,
  `seasonTurnTint(green, autumn)`, `seasonDryTint(green)` (toward straw of the same
  luminance, at most 85 %), `seasonSnowOnFlat(normalUp, slope)` (up-facing 0.75..0.95,
  slides off at slope 0.25..0.5 where slope is 0 flat to 1 vertical), `seasonSnowLineM(base)`,
  `seasonBloom()`, `seasonPhase()`. Each returns today's value exactly at neutral. CPU mirrors
  in `cpu.ts` share the constants.
- `blendSeasonLook` (numbers straight, phase the short way round the circle) and
  `seasonLookChannel(renderer, sample, initial)` in `season-preview/channel.ts`.
- Render worker: `RenderWorkerHooks.onSeasonLook(target)`, called once the renderer exists,
  with `{ setSeasonLook }`. The worker had no generic path to the renderer for a web bridge
  (bridges only see passes), and a new `MainToRender` message would have been a core
  contract change; the hook is additive and keeps it inside the render package.
  `worker.ts` and `src/index.ts` are outside the task's `owns` (small additive edits).
  Note for `web-season-look` (#5211): the web app's render-bridge hook merging has to pass
  `onSeasonLook` through.
- Workbench `season-look.html` (+ `season-look.ts`): the eight numbers as sliders, neutral and
  spring/summer/autumn/winter presets, and a read-out of the uniform bytes, over the water
  workbench's terrain, sky and river scene. Trees and ground cover are not in the scene yet:
  their pass tasks (#5208, #5209) add them when they read the look. Card added under
  "M3–M4" (15 workbenches); gallery test count 40 to 41.
- No render pass added, so no Flag Hub row is needed.

## Tests

- Node `season-look/season-look.test.ts`: neutral writes the same bytes as no season; a look
  lands in its eight floats only; setter sanitises, clamps, `null` restores, no allocation;
  CPU mirrors exact at neutral; channel blend (short way round) and hold/restore through a
  real `SeasonPreview`.
- Browser `season-look/wgsl.browser.test.ts`: the helpers compile after
  `FRAME_UNIFORMS_WGSL` and a compute shader's results match the CPU mirrors at sample points
  for three looks, exactly at neutral.

## Result

No visible effect in the game yet: nothing reads the numbers until the pass tasks land, and
the neutral look is today's look, so no golden image changes.
