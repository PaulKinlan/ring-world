---
id: contract-season-look
title: "Season look in the frame uniforms (contract)"
milestone: ideas
wave: 28
package: packages/core
owns:
  - packages/core/src/frame-uniforms.ts
  - packages/core/src/season-look.ts
depends_on: []
critical_path: false
size: S
design: [62-the-land-through-the-year.md]
---

## Goal

Add the season look (design 62) to the shared contracts: a `SeasonLook` type, its neutral
value, and two `vec4<f32>` at the end of `FrameUniforms`, so that worldgen, the renderer and
the web app agree on one shape. Additive only: with the neutral value written, every pass draws
exactly what it draws today.

## Consumes

`FRAME_UNIFORMS_WGSL`, `FRAME_UNIFORM_OFFSETS`, `FRAME_UNIFORM_FLOATS`, `writeFrameUniforms`
in `packages/core/src/frame-uniforms.ts`.

## Produces

- `interface SeasonLook { leaf; turn; snow; dry; bloom; phaseSin; phaseCos; snowLineShiftM }`
  (all `number`; ranges as in design 62) and `NEUTRAL_SEASON_LOOK`.
- `createSeasonLook(): SeasonLook`, `sanitizeSeasonLook(input, out)` (clamps, replaces
  non-finite values with neutral, limits `snowLineShiftM` to ±3000 m).
- `FrameUniforms` gains `season: vec4<f32>` (leaf, turn, snow, dry) and
  `seasonExtra: vec4<f32>` (bloom, phase sin, phase cos, snow line shift m) at the end;
  offsets `season: 132`, `seasonExtra: 136`; `FRAME_UNIFORM_FLOATS = 140`.
- `FrameUniformValues.season?: SeasonLook`; `writeFrameUniforms` writes neutral when absent.

## Steps

1. Tests first: offsets are 16-byte aligned and match the WGSL struct (existing layout test
   pattern); absent `season` writes neutral; sanitising clamps and rejects NaN.
2. The type, neutral value and helpers.
3. The two struct fields. Search the repo for hard-coded `528` or `132` frame sizes and list
   them in the log; fix the ones in `packages/core`, open a `found` issue for any elsewhere.

## Definition of done

Tests pass; `pnpm check` passes; no golden image changes anywhere (the neutral value is
today's look); log in `docs/log/`.

## Out of scope

Computing the look (`worldgen-season-look`); the renderer setter (`render-season-look`);
any pass reading it.
