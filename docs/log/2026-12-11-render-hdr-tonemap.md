# 2026-12-11: render-hdr-tonemap (#4893)

Claude Code (Fable 5.2), thread "Build the HDR sky". Third of the four W1 tasks
(`docs/design/42-hdr-sky.md`). Nothing sends a headroom above 1 or asks for the extended
canvas yet (that is `web-hdr-sky`), so the game is unchanged.

## What was built

- `packages/render/src/post/hdr-gain.ts`: the gain formula on the CPU (`hdrGain`), the
  share of the frame that would be boosted (`boostedFraction`, from the exposure
  histogram), `areaLimitFor` (free up to 5% of the frame, 0 at 10%), and
  `hdrGainState(state, histogram, flashActive, dtS, options)`, which writes the combined
  limit into the state it is given and allocates nothing. The limit falls at 2 per second
  and rises at 1 per second, starts at 0 (so turning HDR on fades in), drops to 0 on the
  frame a flash is active, and with "soften flashes" stays at 0 for two seconds after.
- `tonemap.wgsl`: overrides `TM_HDR` and `TM_EXTENDED`, both false by default.
  `gain = 1 + (H - 1) * smoothstep(1, 4, log2(L)) * limit`, applied to linear colour after
  the tone curve; `L` is the luminance going into the curve. `H` is the fourth lane of the
  `exposure` uniform clamped to 1..4; `limit` is `params.reserved.w` (slot 31; slot 30 was
  already in use by the post pass). `TM_EXTENDED` writes the canvas encoding from
  `render-hdr-output` and does not clamp above 1.
- `tonemap.ts`: the CPU reference takes `hdrHeadroom`, `hdrLimit` and `extended`; pipelines
  are cached per format and range.
- `post/hdr-limit.ts`: `HdrLimitTracker` reads the histogram back every fourth frame
  without blocking and feeds `hdrGainState`.
- Wiring: `HifiFrameContext.outputRange`, the renderer passes the effective range, the
  worker stores the clamped headroom from `init` and `setQuality`, and the frame uniforms
  write it.

## Edits outside the task's `owns`

`post/pass.ts`, `post/hdr-limit.ts`, `post/hdr-gain.browser.test.ts`,
`post/tonemap.test.ts` (two new pinned constants), `frame/hifi-hooks.ts`,
`frame/renderer.ts`, `frame/uniforms.ts`, `worker.ts`. The gain cannot reach the screen
without them.

## Checked

- Node: 14 tests in `hdr-gain.test.ts` (gain is 1 up to one stop over white; 1 when H is 1,
  0 or missing; never above H; area limit reaches 0 at a tenth of the frame; flash forces
  1 on the same frame; rate limits hold).
- GPU (Chromium, software): with the gain compiled in and H = 1, H = 0 or limit = 0 the
  `rgba8unorm` output matches today byte for byte; the extended output matches the CPU
  reference and never passes H; the flash case equals the H = 1 picture; the area limit is
  driven by the real histogram.

## Approximations and what is not done

- The area limit assumes frame exposure 1 when it reads the histogram, and is not applied
  in manual exposure.
- Step 4 (flash test scene) was not run: there is no general flash limiter in the post
  pass, only the post-tone-map hook point. Lightning in `weather/model.ts` is bounded by
  construction but does not tell the post pass when it fires. `PostPass.setFlashActive`
  is the entry point; wiring lightning to it is found issue #5000 and should land before HDR
  is on by default.
- Step 5 (cost) was not measured: the cloud container has a software GPU, so timings mean
  nothing. `needs-gpu-check`: post pass with and without `TM_HDR` at 1440p against the
  0.2 ms hero and 0.3 ms laptop limits. Until measured, only Low is held to standard.
- By eye, on an HDR screen (Paul): star at noon, lit arch at night, end of an eclipse; no
  banding, no hue shift.
