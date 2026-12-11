---
id: light-ring-repairs
title: "The light function honours faults and repairs"
milestone: ideas
wave: 28
package: packages/light
owns:
  - packages/light/src/faults/**
depends_on: [contract-ring-faults, worldgen-ring-faults]
critical_path: false
size: M
design: [55-repairs-you-can-see-from-anywhere.md]
---

## Goal

With faults present, dead segments are dark and stalled plates stand still; with a fault repaired, that part behaves as designed. Ground, arch and overview all follow from the one function.

Idea G5 (Repairs you can see from anywhere). Flag-only (`?flags=ring-repairs`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The light evaluation functions in `packages/light`; `RingFault`, `RepairSet`.

## Produces

- Fault-aware variants of the light evaluation, selected by the optional input.
- Budget: no more than 10 percent slower than today with 16 faults.

## Steps

1. Tests first: no faults is bit-identical to today; a repaired fault equals no fault; a stalled plate gives its province permanent day or night as placed.
2. Build; benchmark.

## Definition of done

Tests and budget pass; before and after renders of the arch for one repair are in the log.

## Out of scope

Doing repairs.
