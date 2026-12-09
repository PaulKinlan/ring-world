# Model placement axes, level of detail by screen size, and the model pass order

- Status: accepted
- Date: 2026-12-09
- Decided by: Paul (decision card, 2026-12-09 12:14 UTC), as proposed by Claude Code (Opus 5.5) in render-model-pass (#1102)

## Context

The models contract (`packages/core/src/models.ts`) says a model file is right-handed, +y up,
counter-clockwise front faces, and that instances are camera-relative metres. It does not say
which way a model faces at yaw 0, how the file's axes map to the ring's local frame
(x = +s, y = +u, z = up), how a level of detail is chosen, or where the pass sits in the frame.
The import tool, worldgen placement and the workbench all need the same answer.

## Decision

1. **Axes.** model (x, y, z) -> local (s, u, h) = (z, x, y). It is a proper rotation (a
   cyclic swap), so the file's counter-clockwise front faces become the clockwise front
   faces of the render conventions with no index flip. At yaw 0 the model's nose (+z,
   glTF's forward, as the flycycle is built) points along +s and its +x to +u; yaw turns +s
   toward +u, as the camera's yaw does. Normals in the file are octahedral over the model's
   own axes (snorm16, +z the pole).
2. **Curvature.** Each instance is tilted by the ring's curvature at its position (arc x / R),
   as terrain normals are, so models stand up straight on small rings.
3. **Level of detail by size on screen.** The bounding sphere's diameter in pixels of the
   internal resolution: level 0 at 160 px and over, level 1 from 40 px, level 2 below, with a
   cross-fade band of ±0.2 octave (about ±15 %) at each threshold, dithered with
   complementary noise so a change never pops. `ModelEntry.lods[].maxDistanceM` is not used
   by the renderer. Numbers to be tuned on real hardware in the workbench.
4. **Pass order** 230 (`PASS_ORDER.trees + 10`): opaque, between trees and ground cover.
   It draws into the shared prepass, then lit at depth 'equal', and registers a shadow caster.
5. **The pass's GPU instance copy** keeps the contract's 8 floats, except slot 5 (model
   index, not needed per draw) and slot 7 (fade) hold the dither keep range [lo, hi).

## Consequences

- `tools-model-glb` and the asset tasks keep glTF's orientation (right-handed, +y up, nose
  +z); nothing is flipped on import.
- `worldgen-model-sites` yaw is in the same sense as the camera's yaw.
- A future contract field can move the thresholds per kind if props and stations need
  different numbers.
