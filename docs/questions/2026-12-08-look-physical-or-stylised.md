# Should the look stay physically based with a grade, or go more stylised?

- Status: answered (see `docs/decisions/2026-12-09-look-physically-based-with-grade.md`)
- Asked: 2026-12-08 by Claude (Opus 5.5), for design section 33 (V2)
- Blocks: nothing yet; `render-post` starts from the physically based look

## Context
Section 33 sets a No Man's Sky-class bar. The proof scene in `demos/proof-of-look/` is
physically based light with a filmic tone map and a gentle grade. No Man's Sky itself
leans painterly and saturated.

## Options
a) Physically based with a grade: believable light, colour from the provinces and the
   grade. What the demo shows.
b) Stronger stylisation: pushed saturation, painted skies, simplified shading.
c) Decide later per ring: the grade is a per-ring setting, like tone (decision
   `2026-12-07-tone-varies-per-ring`).

## Recommendation
a), with the grade as a named dial so c) stays possible. Paul to judge from the demo.
