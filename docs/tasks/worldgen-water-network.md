---
id: worldgen-water-network
title: "River and lake network per province, grown upstream from fixed crossings"
milestone: M1.5
wave: 6
package: packages/worldgen
owns:
  - packages/worldgen/src/water/network/**
  - packages/worldgen/src/water/job.ts
depends_on: [contract-water, worldgen-terrain]
critical_path: false
size: L
design: [35-water.md, 03-procedural-generation.md, 15-province-themes.md]
---

## Goal

Lay out where water goes before any terrain is shaped: great rivers, a drainage tree
per province, and lakes, all deterministic and seamless (decision
`2026-12-08-rivers-first`).

## Consumes

`contract-water` types and the `genWaterNetwork` job; the worldgen context, province
lookup and climate fields from `worldgen-terrain` (`context/`, `terrain/layers.ts`);
`@arcward/rng`, `@arcward/noise`, `@arcward/detmath` only (determinism rules, plan
section 3).

## Produces

- `network/crossings.ts`: for every province border, the points where rivers cross
  and the bed height at each, decided at ring scale so that provinces form a downhill
  graph ending in a sea or a salt pan. Pure function of the ring key and the two
  province ids; both sides compute the same answer.
- `network/tree.ts`: for one province, a lattice (cell size by ring class, 1 to 4 km)
  turned into a drainage tree grown upstream from its outlets and outflow crossings,
  with inflow crossings as fixed sources. Every cell has exactly one downstream
  neighbour; bed height never rises downstream. Discharge per cell from upstream
  area times rainfall; width, depth and speed from discharge.
- `network/lakes.ts`: lakes as tree nodes with a level (the outlet's height) and a
  polygon; lakes with no outlet in dry provinces are lower and marked salty.
- `network/features.ts`: waterfalls and rapids where the bed drops steeply, and the
  rim cascades (decision `2026-12-08-rim-cascades`), as a list with position, drop and
  discharge. These are notable places for the explore loop later.
- `network/pack.ts`: the network packed into one `ArrayBuffer` (documented layout,
  version byte first) and unpacked; `job.ts` answers `genWaterNetwork` with it. An
  in-memory cache keyed by ring key and province id.

## Steps

1. Tests first: every cell reaches an outlet; bed heights are monotone; the two sides
   of a border agree on crossings bit for bit; the same ring key gives the same packed
   bytes in Node and Chromium (golden hash for three ring names, each class).
2. Arid provinces: rivers flagged dry-most-of-the-time; wet ones may braid (flag only).
3. Benchmark one province: under 50 ms (`BUDGETS.waterNetworkMs`) in a worker; fail
   only at ten times that (AGENTS.md rule 9).

## Definition of done

Tests and golden hashes pass in both runtimes; a workbench page (or a PNG written by a
test helper) shows the network of one great, one orbital and one small ring province
for Paul's eye: rivers visibly designed, no river ending nowhere.

## Out of scope

Carving terrain and `waterAt` (`worldgen-water-carve`); groundwater; anything drawn.
