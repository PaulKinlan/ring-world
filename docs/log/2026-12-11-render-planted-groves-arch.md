# 2026-12-11: render-planted-groves-arch (#4941, idea G6 seed carrying)

Tool: Claude Code (Fable 5.2), thread "Build seed carrying". Task file
`docs/tasks/render-planted-groves-arch.md`, design `docs/design/56-seed-carrying.md`.

## What I did

`packages/worldgen/src/groves/overview.ts`, exported from `@arcward/worldgen`:

- `groveOverviewPatches(ctx, overview, plantings, timeS, opts?)`: the texels groves change,
  as a patch list `{ x, y, offset, rgb, before }`. Pure.
- `applyGrovesToOverview(...)`: writes the patches into `overview.albedo` in place and
  returns them. `undoGroveOverviewPatches(overview, patches)` puts the old bytes back.
- Works on a full overview or a band of rows. Water texels (alpha 255) are left alone.

The task file gives `applyGrovesToOverview(overview, plantings, timeS)`. It also takes the
ring context first, because the fit of a planting and the plant's leaf colour come from it.

## What I found: a grove is far smaller than an arch texel

Overview texel sizes (along the ring by across it): small ring 7.7 km by 5 km; bishop 1.5 km
by 7.8 km; tuned 77 km by 312 km; orbital 1,427 km by 188 km; great 58,675 km by 50,000 km;
island three 5 m by 500 m; rama 12 m by 781 m. A grove is at most 192 m across. So to scale
it changes nothing on any ring, and is a real patch only on cylinder worlds.

Design 56 says the player should find the grove on the arch, so a full-grown grove also
marks the one texel it stands in. That is a choice for Paul: question
`docs/questions/2026-12-11-groves-on-the-arch.md`, proposed decision
`docs/decisions/2026-12-11-groves-mark-the-arch.md`. Built as the recommended option.

## Checked

- 8 tests in `overview.test.ts`: a young grove changes nothing; a full-grown one changes
  exactly its own texel on a ring; to scale only it changes nothing there; a failed planting
  leaves no mark; apply touches at most three bytes and undo restores every byte; a band of
  rows gets only its own texels; on island three the patch grows with the grove and stays
  inside its extent; record order does not matter.
- Before and after, drawn from the overview bytes (not a GPU render):
  `2026-12-11-render-planted-groves-arch/overview-small-ring.png` (one texel changes from
  [17, 37, 11] to [71, 93, 108], a frost larch grove) and `overview-island-three.png`
  (39 texels).

## Not done

- The definition of done asks for a before and after arch render. The cloud container has
  no real GPU and canvas screenshots crash the page there, so the pictures above are the
  overview map itself. The arch draws this map, so the texel will show, but nobody has seen
  it in the sky yet: that is part of Paul's try of `?flags=seed-carrying` after #4942.
- Nothing uploads patches to the GPU yet. #4942 wires it through the page; if the render
  worker needs a new way to update a few texels, that is an issue for its owner.
