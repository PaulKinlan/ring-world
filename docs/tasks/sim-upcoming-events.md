---
id: sim-upcoming-events
title: "What happens next at a place: a search over the time functions"
milestone: ideas
wave: 27
package: packages/sim
owns:
  - packages/sim/src/upcoming/**
depends_on: []
critical_path: false
size: M
design: [46-the-ring-keeps-time.md]
---

## Goal

For a place on a ring and a time window, return the notable events that will happen there, found by searching the existing functions of time. Pure and deterministic.

Idea W6 (The ring keeps time while you are away). Flag-only (`?flags=ring-alerts`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

Day, night and eclipse timing from `packages/light`; season phase and weather from `packages/worldgen/src/weather`; migration positions from `packages/worldgen/src/ecology`. Use each one's public functions as merged; do not copy their maths.

## Produces

- `upcomingEvents(ctx, place, fromS, toS, kinds): UpcomingEvent[]` with `{ kind, startS, endS, strength, where }`, kinds `eclipse | season-turn | storm | migration | first-light`.
- A coarse-then-fine search so a 3 day window costs under 5 ms per place.
- Event providers are registered one per kind, so a kind whose source is missing or flagged off simply returns nothing.

## Steps

1. Tests first: an eclipse found by the search matches the light function sampled directly at that time; results are identical for the same inputs; an empty window returns nothing.
2. Eclipse and season-turn providers first, then storm and migration.
3. Benchmark.

## Definition of done

Tests and the 5 ms budget pass; a table of the next ten events at three places on two rings is in the log.

## Out of scope

Any interface or notification.
