---
id: sim-first-lap
title: "Track a lap of the ring from a lap cairn"
milestone: ideas
wave: 27
package: packages/sim
owns:
  - packages/sim/src/lap/**
depends_on: []
critical_path: false
size: S
design: [53-first-lap.md]
---

## Goal

The sim knows how far round the ring the player has gone from their lap cairn, in which direction, by what means, and when the lap is complete.

Idea G3 (First lap). Flag-only (`?flags=first-lap`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

Ring coordinates and circumference from the ring context; the cairn records; the travel mode from the player and craft state; the journal's entry API.

## Produces

- `startLap(cairnId)`, `lapProgress(): { fraction, direction, mode, distanceLeftM }`, a `lapComplete` event and a journal entry.
- A table in the log: lap length and time on foot, by glider and by craft for every preset, with a recommendation of which presets offer a lap.
- Works on cylinders (lap around the axis).

## Steps

1. The table first; post it on the issue.
2. Tests first: walking forward and back does not complete a lap; crossing the coordinate seam is seamless; the mode recorded is the fastest one used; progress survives a reload.
3. Build.

## Definition of done

Tests pass; the table is in the log and on the issue.

## Out of scope

The marker and HUD.
