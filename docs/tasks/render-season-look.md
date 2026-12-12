---
id: render-season-look
title: "Renderer setter, shared WGSL and preview channel for the season look"
milestone: ideas
wave: 28
package: packages/render
owns:
  - packages/render/src/season-look/**
  - packages/render/src/frame/renderer.ts
  - packages/render/src/frame/uniforms.ts
  - packages/render/src/season-preview/channel.ts
  - packages/render/workbench/season-look.html
  - packages/render/workbench/season-look.ts
depends_on: [contract-season-look]
critical_path: false
size: M
design: [62-the-land-through-the-year.md, 59-watch-a-year-pass.md]
---

## Goal

The renderer carries the season look into the frame uniforms every frame, with helpers every
pass can use in WGSL, and the season preview can hold and blend it like any other season
input. After this the pass tasks only add shader terms.

## Consumes

`SeasonLook`, `NEUTRAL_SEASON_LOOK`, `sanitizeSeasonLook`, the new `FrameUniforms` fields
(`contract-season-look`); `setArtDials` in `frame/renderer.ts` as the pattern;
`createSetterChannel` and `SeasonChannel` in `season-preview`.

## Produces

- `Renderer.setSeasonLook(look: SeasonLook | null)`: sanitises, stores, written into the
  frame uniforms each frame; `null` means neutral. Also a render worker message
  `setSeasonLook` if the worker has no generic path for it (additive).
- `SEASON_LOOK_WGSL` in `packages/render/src/season-look/`: `seasonLeaf()`,
  `seasonTurnTint(green, autumn)`, `seasonDryTint(green)`, `seasonSnowOnFlat(normalUp, slope)`,
  `seasonSnowLineM(baseM)`, `seasonBloom()`, all reading `frame.season` / `frame.seasonExtra`;
  each returns today's value exactly at neutral. CPU mirrors for tests.
- `seasonLookChannel(renderer)` and `blendSeasonLook(a, b, mix, out)` in
  `season-preview/channel.ts` (phase blended on the circle).
- Workbench `season-look.html`: sliders for the eight numbers over a scene with trees, grass,
  terrain and water, and a "neutral" button.

## Steps

1. Tests first: neutral writes match today's uniform bytes; non-finite input is neutral; WGSL
   helpers compile and match their CPU mirrors at sample points; the channel holds normal
   pushes during a preview and restores on leave.
2. Setter and uniform write; WGSL helpers; channel; workbench.

## Definition of done

Tests pass; no golden image changes (nothing reads the numbers yet); workbench card added and
workbench counts updated; `pnpm check` passes; log in `docs/log/`. No visible effect in the
game yet: say so in the log.

## Needs a real GPU

Nothing beyond what the pass tasks measure.

## Out of scope

Any pass reading the numbers (the three pass tasks); computing them (`worldgen-season-look`);
the web bridge and flag (`web-season-look`).
