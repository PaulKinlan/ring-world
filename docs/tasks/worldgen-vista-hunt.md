---
id: worldgen-vista-hunt
title: "Generate a solvable vista hunt for a ring and a day"
milestone: ideas
wave: 27
package: packages/worldgen
owns:
  - packages/worldgen/src/vista-hunts/**
depends_on: []
critical_path: false
size: M
design: [57-vista-hunts.md]
---

## Goal

For a ring and a date, return one hunt: a template, the real place and time window that satisfy it, and two clues. Deterministic, and never unsolvable.

Idea G7 (Vista hunts). Flag-only (`?flags=vista-hunts`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

Notable features (`sectorFeatures`, `featuresNear`); feature names from `packages/address`; star, eclipse and day or night functions from `packages/light`; `@arcward/rng`.

## Produces

- `vistaHunt(ctx, dateUTC): VistaHunt` with `{ template, place, window, clue, plainClue, tolerance }`.
- Six templates as data, each a predicate over (pose, time) plus a search strategy.
- Budget: under 200 ms on the worldgen worker, once a day.

## Steps

1. Tests first: for 200 ring and date pairs across the presets a hunt is always found; the hunt's own predicate holds at its place and window; clues contain no coordinates.
2. Build templates one at a time.

## Definition of done

Tests and budget pass; hunts for seven days on two rings are in the log.

## Out of scope

Checking photos.
