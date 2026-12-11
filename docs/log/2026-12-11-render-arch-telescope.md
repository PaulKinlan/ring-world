# 2026-12-11: render-arch-telescope (#4931, idea G4, design 54)

Tool: Claude Code (Fable 5.2), project thread "Build the arch telescope".

## What was built

`packages/render/src/arch-telescope`: `ArchTelescopePass`, the eyepiece. It is registered as the
lazy pass `arch-telescope` behind the flag of the same name, off by default. Nothing in the game
page calls it yet; that is #4932.

- `setView({ dir, zoom, patch })` opens the eyepiece, `setView(null)` closes it. Zoom is clamped
  to 4 to 200.
- One fullscreen triangle, scissored to the inset and cut to a circle in the shader. Order is
  `PASS_ORDER.resolve - 14`.
- Backdrop: a copy of at most 256 by 256 pixels of the scene colour round the aim, magnified.
- Patch: 128 by 128 albedo and a second texture holding slope along, slope across, cloud and an
  on-ring mark. Both upload once per patch object, not per frame.
- Placement: `telescopeAim` intersects the gaze with the ring floor (far root, float64) and
  `telescopeFootprint` measures metres per radian along the two screen axes by finite
  differences over 2 milliradians. The shader then maps screen offset to patch coordinates
  linearly.
- Light: `lightAt(ring, absS, u, ctx.timeS)` at the far place gives sun visibility and sky
  light; the lighting terms are the same as the sky pass uses for the far arch, so a patch in
  shadow reads as night with a small fill.
- Haze grows with range over ring radius and mixes the patch toward the backdrop.

## Decisions made while building

- The pass takes a structural `ArchTelescopePatchInput` and not `TelescopePatch`, because the
  layer rule stops render importing worldgen. The worldgen type satisfies it without a copy.
- When the renderer gives no `sceneColorTexture` (the plain, non high fidelity path), the pass
  blends with premultiplied alpha and leaves the picture showing round the patch, instead of a
  flat disc.
- The footprint is measured over a fixed small angle and not over the whole field. At 4 times
  the field is wider than the ring, and rays at its edge miss the floor.
- The light uses the frame's time, which is what the player is shown. Anything that counts (a
  pin, a readout of local time) belongs to the page and must use the ring's own time.

## Checks

- Node tests with a mock device: closed costs zero draws, copies and uploads; open is one draw
  and one copy; a patch uploads once; the far place in shadow is lit as night; aims at open sky
  and off the side give no place; a new ring drops the old patch.
- Browser test on WebGPU: closed leaves the picture untouched; open changes pixels inside the
  circle only; the night patch is darker than the day one.
- Workbench: `/wb/render/arch-telescope.html` on the dev server, with a zoom slider. Screenshots
  at 4, 40 and 200 times are in the project files (`arch-telescope/eyepiece-*.png`).

## Not done, and why

- **Needs a real GPU.** Cloud containers draw with a software GPU. Not checked: the zoom is
  smooth, the join between arch and patch cannot be seen, and the 0.4 ms budget. The software
  GPU reported a median of 1.56 ms for the pass, which says nothing about real hardware. The PR
  carries `needs-gpu-check`.
- The workbench patch shows steps along its coast at 40 and 200 times, although the textures
  are sampled with linear filtering. A patch is 128 texels across whatever the zoom, so a coast
  seen close is coarse. Whether that needs a finer patch or a softer water edge is left for the
  look on a real GPU.
