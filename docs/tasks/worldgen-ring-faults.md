---
id: worldgen-ring-faults
title: "Generate each ring's faults and their repair sites"
milestone: ideas
wave: 28
package: packages/worldgen
owns:
  - packages/worldgen/src/faults/**
depends_on: [contract-ring-faults]
critical_path: false
size: M
design: [55-repairs-you-can-see-from-anywhere.md]
---

## Goal

Every ring has a deterministic list of faults fitting its class, day scheme and tone, each with a reachable repair site.

Idea G5 (Repairs you can see from anywhere). Flag-only (`?flags=ring-repairs`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

`RingFault`; ring class, day scheme and tone from the spec; the lore generator's history where it names failures; cave and undercroft placement for sites.

## Produces

- `ringFaults(ctx): RingFault[]`: none on pristine rings, several on failing ones; sizes spread from one-person to community scale.
- Sites placed where they can be reached (a test walks the access route in the generator's own terms).

## Steps

1. Tests first: determinism; fault kinds match the day scheme (no shadow plate faults on a ring without plates); every site is reachable.
2. Build; a workbench map of one ring's faults.

## Definition of done

Tests pass; the fault list for the default first ring is in the log.

## Out of scope

Changing the light.
