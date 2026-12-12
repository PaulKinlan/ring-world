# 2026-12-12 contract-season-look (#5204)

Claude Code (Opus 5.5), thread "Show the seasons on the land".

## What I did

- `packages/core/src/season-look.ts`: `SeasonLook` (leaf, turn, snow, dry, bloom, phaseSin,
  phaseCos, snowLineShiftM), `NEUTRAL_SEASON_LOOK` (frozen), `createSeasonLook`,
  `copySeasonLook`, `sanitizeSeasonLook` (clamps each field, non-finite or missing fields
  become neutral, the phase pair is put back on the unit circle, a zero pair becomes the
  neutral phase, snow line shift limited to ±3000 m), lane constants `SEASON_LANE` and
  `SEASON_EXTRA_LANE`.
- `FrameUniforms` gains `season` and `seasonExtra` (two `vec4<f32>`) after `artDials`:
  offsets 132 and 136, `FRAME_UNIFORM_FLOATS` 140, `FRAME_UNIFORMS_BYTES` 560.
  `FrameUniformValues.season?` is written as given; absent writes the neutral look.
- `season-look.ts` is re-exported from `frame-uniforms.ts`, so `index.ts` (not owned by this
  task) needed no edit.
- Tests first: `season-look.test.ts` (layout, neutral when absent, earlier floats unchanged,
  lanes, sanitising, NaN, phase normalisation). The existing WGSL layout test in
  `frame-uniforms.test.ts` checks the new fields against the struct too.

## Hard-coded frame sizes found

- `packages/core/src/hdr-output.test.ts` asserted the whole layout and 132/528: now a
  `toMatchObject` on the old offsets plus 140/560 (fixed here).
- Comments saying "528-byte" in `packages/render/src/frame/uniforms.ts` and
  `frame/renderer.ts`: owned by `render-season-look` (#5207), fixed there.
- Mock buffers `size: 528` in `packages/render/src/models/pass.test.ts` and
  `packages/render/src/clouds/lifecycle.test.ts`: mocks with no size check, harmless; found
  issue opened so they use `FRAME_UNIFORMS_BYTES`.
- Every real buffer and `Float32Array` uses `FRAME_UNIFORMS_BYTES` / `FRAME_UNIFORM_FLOATS`,
  and no pass keeps its own copy of the struct (all use `FRAME_UNIFORMS_WGSL`).

## Result

No visible effect: nothing reads the new fields yet and the neutral value is today's look,
so no golden image changes.
