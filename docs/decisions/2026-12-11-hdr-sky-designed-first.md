# The HDR sky is the first new web platform idea to design

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul, 2026-12-11 15:50 UTC, on a card in the thread "Audit gaps and brainstorm new ideas" (option "W1 HDR sky"); proposed by Claude Code (Fable 5.2)

## Context

The gap audit (`docs/reviews/2026-12-11-gap-audit-and-ideas.md`) listed ten ideas that use
newer Chrome features. Paul was asked which to design first.

## Decision

W1, the HDR sky, is designed first: on an HDR screen the star is truly bright, the arch glows
and an eclipse's diamond ring dazzles, using the WebGPU canvas `toneMapping: "extended"` mode
with a wide-gamut colour space. Standard screens stay as they are. Not chosen for now: W2
magic window with a W3 VR spike, W4 screens in the world, W6 the ring keeps time while away.

## Consequences

- Next step is a design section and task files, not code. It must cover feature detection,
  the tone-mapping and grading path (`2026-12-09-look-physically-based-with-grade`), quality
  tiers, the flash limits in design 30, and a real-GPU check on an HDR display.
- The other nine ideas stay in the review as candidates.
