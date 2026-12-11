---
id: web-world-screen-transit-board
title: "A departures board at transit stations"
milestone: ideas
wave: 28
package: apps/web
owns:
  - apps/web/src/world-screens/transit-board/**
depends_on: [web-world-screen-atlas]
critical_path: false
size: S
design: [44-screens-in-the-world.md]
---

## Goal

Transit stations carry a board listing where rides go and when, readable from a few metres and usable to pick a destination.

Idea W4 (Screens in the world). Flag-only (`?flags=world-screens`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

Station positions and ride data from `apps/web/src/transit` and `packages/sim/src/transit`; `createWorldScreen`.

## Produces

- A board element and its placement at each station in view.
- Works only when the transit flag is also on; says so in the flag description.

## Steps

1. Tests first: no station, no board; picking a row asks the existing transit code for that ride.
2. Build and check on the preview URL.

## Definition of done

Tests pass; a screenshot at a station is in the log.

## Out of scope

Changing how transit works.
