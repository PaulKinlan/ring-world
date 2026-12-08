# Should the arch overview show lakes and great rivers now, at the cost of building every province's water network?

- Status: answered 2026-12-08 13:25 UTC: b) build every network (decision `2026-12-08-overview-inland-water`)
- Asked: 2026-12-08 by Claude Code (Opus 5.5), for task worldgen-water-carve (#322)
- Blocks: nothing yet (the overview keeps its sea-only water mask meanwhile)

## Context
The task asks for the overview's water mask (the arch in the sky, 35 and 04) to include great
rivers and lakes wide enough to see. Rivers are never wide enough: the widest is about 2.2 km
and an overview texel is 1.5 to 58,000 km on its long side, depending on the ring class.
Lakes can be: on the small ring a large lake is about 20 km across against 7.7 x 5 km texels.
But knowing where the lakes are means growing every province's network: 2,358 provinces on
the small ring at 25 to 95 ms each, minutes of worker time, against a 300 ms overview budget.

## Options
a) Leave inland water off the overview for now; a follow-up task finds lakes from the
   ring-scale province graph (cheap) and adds them later. The arch shows seas only, as today.
b) Build every province's network when the overview is made. Lakes appear on the arch, but
   the first view of a new ring waits minutes for it (or the arch fills in slowly).
c) Ask me later.

## Recommendation
a): the arch's water would change by a few texels at most, and option b) would make the first
view of every new ring far slower. Work continues on a).
