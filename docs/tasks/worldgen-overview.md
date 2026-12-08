---
id: worldgen-overview
title: "Whole-ring overview map for the sky"
milestone: M1
wave: 4
package: packages/worldgen
owns:
  - packages/worldgen/src/overview/**
depends_on: [worldgen-terrain]
critical_path: true
size: S
design: [03-procedural-generation.md, 04-rendering.md]
---

## Goal

The low-detail map of the whole ring that the sky pass reads, built from
`sampleCoarse` so the arch shows what is really there.

## Consumes

`sampleCoarse`, `ringContext` from `worldgen-terrain`; `OverviewData` from `core`.

## Produces

`generateOverview(ctx, width, height, rows?: [number, number]): OverviewData` (rows
let the pool split the job), and `overview/job.ts` handling `GenJob` of kind `genOverview` (result kind `overview`). Default size
by class: great 16384 × 32, orbital 8192 × 32, small 4096 × 64, tuned 8192 × 64
(adjust by measurement, keeping the arch's apparent resolution about one texel per
pixel at 1080p).

## Steps

1. Tests: overview texel equals `sampleCoarse` at its centre; columns 0 and
   `width - 1` are neighbours (wrap); golden fingerprints per preset.
2. Implement and bench (budget: under 300 ms total split across the pool).

## Definition of done

Tests and budget pass. Showing real overviews in the sky is done by `m1-integration` in
`apps/web`, where the worldgen worker's `overview` result is handed to the sky pass:
`render` does not depend on `worldgen`.

## Out of scope

Clouds and weather on the arch (23).
