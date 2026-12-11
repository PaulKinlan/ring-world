---
id: worldgen-migration-journeys
title: "Turn migration corridors into journeys with named stages"
milestone: ideas
wave: 28
package: packages/worldgen
owns:
  - packages/worldgen/src/journeys/**
depends_on: []
critical_path: false
size: M
design: [58-follow-the-migration.md]
---

## Goal

For a ring and a year, list the journeys worth following: which lineage, the route, the stages with places and time windows, and where the herd is at any time.

Idea G8 (Follow the migration). Flag-only (`?flags=follow-migration`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

Migration corridors and the ecology grid; notable features and water crossings; feature names.

## Produces

- `migrationJourneys(ctx, year): Journey[]` and `herdAt(journey, timeS): { pos, spreadM }`: pure and deterministic.
- A note in the log on season length in real time for each preset.

## Steps

1. The season length note first.
2. Tests first: stages lie on the corridor in time order; `herdAt` agrees with the ecology functions; every stage is on standable ground.
3. Build.

## Definition of done

Tests pass; one ring's journeys with a map are in the log.

## Out of scope

Tracking the player.
