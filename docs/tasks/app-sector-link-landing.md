---
id: app-sector-link-landing
title: "A sector link drops you in front of the best thing in that sector"
milestone: M1.6
wave: 7
package: apps/web
owns:
  - apps/web/src/integration/start-view.ts
  - apps/web/src/integration/start-view.test.ts
depends_on: [worldgen-notable-features, m1-integration]
critical_path: false
size: S
design: [20-core-loop.md, 07-world-addresses.md, 31-onboarding.md]
---

## Goal

20 and 07 promise that a link naming only a sector (`/r/amber-hollow/tavu-mirel`) puts
you somewhere worth seeing. Today it puts you at the sector's centre. Use the sector's
ranked features instead, and do the same for a bare ring link and the home page.

## Consumes

`sectorFeatures` and the `genSectorFeatures` job from `worldgen-notable-features`;
`findStartPlace` and its open-view test in `start-view.ts` as merged (PR 285).

## Produces

- For a link with a sector and no coordinates: stand on open ground 50 to 300 m from the
  sector's best feature, looking at it, using the existing standable and open-view checks.
  If the best feature has no such spot, try the next, up to five, then fall back to
  today's behaviour.
- For a bare ring link: the same, for the sector the existing start search lands in.
- The address bar then shows the exact place, as it does now, so the link a visitor
  copies is exact.
- Deterministic: the same link always lands in the same place. The search keeps to short
  slices (no main-thread task over 50 ms) and asks for the list through the job pool.

## Steps

1. Tests first: a sector link lands within 300 m of that sector's top feature and faces
   it (within 10 degrees) for 20 seeded rings over the five presets; the fallback when no
   feature is usable; the same link twice gives the same place; a link with coordinates
   is untouched.
2. The change.
3. Flag `app-sector-link-landing`; before and after screenshots of five sector links in
   the log.

## Definition of done

Tests pass; first view time (`BUDGETS.firstViewMs`) is not made worse by more than 200 ms
on the bench's boot measure; checked on the preview.

## Out of scope

Link previews and thumbnails (07), a guided tour (issue 279).
