# Cylinder light comes from physical sources, not one generic sky light

- Status: accepted
- Date: 2026-12-10
- Decided by: Paul (card in thread "Finish O'Neill cylinder worlds", 2026-12-14 00:18 UTC: "Accept all four"); proposed by Claude

## Context

A closed cylinder is lit by the same `artificial` light scheme as a ring: its kind (`axis-line` or `track-sun`) is picked from the ring class's list in `packages/ringspec/src/generate.ts`, and the window strips of a banded cylinder are a cutout in the sky pass. There is no source for what lights the real habitats: Island Three is lit by the Sun through window strips and external mirrors; Rama by three axial light strips; a topopolis such as Heaven's River by a central light rod. The light package (`packages/light`) already has the Scheme C machinery for line and moving lamps and a CPU mirror of its shader.

## Decision

Describe a cylinder's light as a list of physical sources, each lit in the existing light package:

- `sun-through-windows`: the star, entering each window strip, redirected by the mirror at the strip's outer edge. Direction and strength follow the star's angle and the strip phase; the land strips are lit only through their window.
- `axial-line`: a lamp along the spin axis (Rama's three strips, the topopolis rod), with intensity falling with distance from the axis and a day cycle from the ring spec's `dayLengthS`.
- The cylinder presets name their sources (`islandThreeBanded`: sun through windows; `rama`: axial line; `heavensRiver`: axial line), instead of a generic `artificial` kind.

The light package keeps one code path for all sources, so a new habitat adds a source entry, not shader code.

## Consequences

- Day and night inside a cylinder follow the source: dusk when the mirrors turn, not a global fade.
- A ring spec's light gains a source list for cylinders; rings are unchanged.
- This is shader and render work behind a flag, with a hero and a laptop setting inside the frame budgets in 34, and before and after screenshots of the reference views. It lands in steps: the source model and its CPU mirror first, then the shader.
- Not chosen: one stronger generic sky light (cannot place a shadow or a strip); baking the lighting into window-strip geometry (no day cycle).
