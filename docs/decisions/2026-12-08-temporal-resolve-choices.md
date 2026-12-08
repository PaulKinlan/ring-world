# Temporal resolve: where it writes, how it reprojects, and how it sharpens

- Status: proposed
- Date: 2026-12-08
- Decided by: Antigravity (Claude Fable 5.2 High), task `render-taa` (#157, PR #346); for Paul to accept

## Context

`docs/tasks/render-taa.md` and `docs/design/34-rendering-pipeline.md` ask for temporal
anti-aliasing with upscaling at order 800, with reprojection, neighbourhood clamping in
YCoCg and sharpening, inside 0.4 ms on the laptop tier. The contract
(`contract-render-hifi`, decision `2026-12-08-render-hifi-contract-choices`) gives the
pass a `motion` target, two `history` textures and the frame uniforms. Some things that
other passes and the frame loop depend on are not settled there. They are settled here,
each with what was not chosen.

## Decision

1. **The resolved image is the history.** The pass writes one texture,
   `targets.historyWrite`, at the output resolution: it is this frame's result (the post
   pass at 850 reads it) and next frame's history. Its **alpha is the accumulated weight
   of the history, 0 to 1, not coverage**; readers ignore it. A freshly made (zeroed)
   history therefore reads as empty, so a resize needs no flag.
   Not chosen: a separate sharpened output beside an unsharpened history. That needs a
   target the contract does not have and a second full-screen pass, which on tile-based
   GPUs costs about as much as the resolve itself.
2. **Sharpening is in the history filter, and only there.** The history is read with a
   cubic filter whose negative lobes the sharpness dial deepens (0.5, Catmull-Rom, to
   0.7). A still image is read at texel centres, where every cubic is exact, so it gets
   no sharpening and needs none; blur comes only from reading the history between
   texels while the camera moves, and that is where it is countered. The per-read gain
   is at most 1.02, the loop gain with the longest history stays below 1, and the clamp
   box bounds any ringing.
   Not chosen: sharpening the new sample (measured: no effect on a high-contrast scene,
   because the result has to stay inside the neighbourhood's range); a post-sharpen
   pass (see 1).
3. **A motion value of (2, 2) means "no vector written".** The prepass clears `motion`
   to it (`MOTION_CLEAR_VALUE`); the resolve treats any |x| of 1.5 or more as unwritten
   and reprojects that pixel from depth through `prevViewProj`. The sky and every pass
   without a `prepass` variant need nothing. Not chosen: clearing to 0, which says "did
   not move" and smears everything static when the camera turns.
4. **Motion is taken from the nearest surface in the 3x3 neighbourhood, at that
   surface's own texel.** An edge keeps the history of the thing in front, and a sloped
   surface (the ground at a grazing angle) gets its own motion rather than this pixel's
   position with a neighbour's depth.
5. **Blending is done after exposure and a tone map that is linear to about display
   white and levels off at 8 times it.** One very bright sample cannot outweigh the
   rest (no fireflies), while ordinary black-and-white detail averages within 12% of
   what light itself would. It needs `frame.exposure.x` to be valid. Not chosen:
   `c / (1 + c)` on raw radiance, which darkened fine high-contrast detail by a third and
   depends on the scene's absolute brightness.
6. **History length follows motion.** A still pixel keeps 24 frames (least flicker), a
   pixel moving a pixel or more per frame keeps 10 (least blur), with a running mean
   while the history fills, so a disoccluded or freshly cut-to pixel converges in a few
   frames instead of sixteen.
7. **Dynamic resolution steps down when most GPU samples are over budget and up only
   when one step up is predicted to stay under 80% of it** (time scales at most with the
   pixel count). At most one step of 5% per 30 frames. Without `timestamp-query` it falls
   back to frame intervals and only ever steps down.
8. **The pass is behind `?flags=taa`** until the frame loop's jitter and resolution hooks
   (`render-hifi-integration`) are wired and it has been looked at on the preview.

## Consequences

- `render-hifi-integration` clears `motion` to `MOTION_CLEAR_VALUE`, keeps the two
  history textures at the output size across internal resolution changes, never clears
  them, and feeds dynamic resolution a whole-frame GPU time.
- `render-post` reads `historyWrite` after order 800 and ignores its alpha.
- Passes that keep their own history (clouds, ambient occlusion) are not affected; they
  can use the same "unwritten" rule for `motion`.
- Very small, very bright things (a lamp a fraction of a pixel wide) come out dimmer
  than their true mean, as with any tone-mapped resolve. The star's disc is several
  pixels across and keeps its core.
- All of this is inside `packages/render/src/resolve/` and can change with a small pull
  request until something else depends on it.
