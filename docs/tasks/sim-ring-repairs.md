---
id: sim-ring-repairs
title: "Repair sites, repair work and the player's own repairs"
milestone: ideas
wave: 29
package: packages/sim
owns:
  - packages/sim/src/ring-repairs/**
depends_on: [light-ring-repairs]
critical_path: false
size: M
design: [55-repairs-you-can-see-from-anywhere.md]
---

## Goal

A player can find a repair site, work on it, and when the work is complete the ring's light changes in their world and stays changed.

Idea G5 (Repairs you can see from anywhere). Flag-only (`?flags=ring-repairs`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

`ringFaults`; the repair-like actions in `packages/sim/src/transit`; the local save pattern.

## Produces

- `repairWork(faultId, amount)`, `repairState(faultId)`, a `repairComplete` event that updates the `RepairSet` given to light.
- Work actions that take real effort (a sequence at the site), tunable per fault.

## Steps

1. Tests first: work accumulates and persists; completion fires once; replay is deterministic.
2. Build.

## Definition of done

Tests pass; a repair completed in a headless sim run changes the sampled light, shown in the log.

## Out of scope

Shared repairs.
