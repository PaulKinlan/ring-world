# Flycycle silhouette: Lancer

- Status: accepted
- Date: 2026-12-09
- Decided by: Paul (card, 12:14 UTC: "A: Lancer")

## Context
Task `assets-model-flycycle` (#1105) asked for three rough silhouettes before building the
model: `docs/questions/2026-12-09-flycycle-silhouette.md`.

## Decision
The flycycle is the **Lancer**: low and long, a swept nose fairing with a short raked screen,
a rider leaning forward, two thruster pods slung beside the hips, twin skid rails. Built in
`tools/models/generate/flycycle.ts`.

Not chosen: Courier (upright scooter), Outrigger (skeletal spine with pods on struts).

## Consequences
- The generator built on the recommendation stands as is (PR 1126).
- Later flycycle work (interior, animation, damage states) keeps this silhouette.
