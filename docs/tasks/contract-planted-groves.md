---
id: contract-planted-groves
title: "Contract for planted groves: the planting list reaches the workers"
milestone: ideas
wave: 28
package: packages/core
owns:
  - packages/core/src/groves.ts
  - packages/core/src/groves.test.ts
  - packages/core/src/messages.ts   # one additive message
  - packages/core/src/index.ts
depends_on: [web-seed-carrying]
critical_path: false
size: S
design: [56-seed-carrying.md, 61-ring-time.md]
---

## Goal

One additive `core` message that carries a ring's planted groves from the page to the render
worker (and to the sim worker when it takes over the seed log), so planted trees can be
drawn. Idea G6 (Seed carrying). Merged by the planning agent; run the whole-workspace
typecheck.

## Consumes

`Planting` as built in `packages/worldgen/src/groves/types.ts` (`id`, `speciesIndex`, `pos`,
`plantedAtS`); `RingKey`; ring time from `ringTimeS` (design 61).

## Produces

- `Planting` moved to (or mirrored in) `packages/core/src/groves.ts`, re-exported from
  worldgen so existing imports keep working.
- A message `setPlantings { ringKey, plantings: readonly Planting[], ringTimeS: number }`
  from the page to the render worker. The whole list is sent each time (at most 256
  records); `ringTimeS` is ring time, never the previewed clock.

## Steps

1. Tests first: the message round-trips through the transport codec; the list is capped at
   256 records.
2. Add the type and the message; no worker handles it yet.

## Definition of done

Whole-workspace typecheck and tests pass. Pure contract with no visible effect, so no flag
file; the log says so.

## Out of scope

Handling the message (`render-planted-groves-world`). Shared plantings (with M4, after the
identity work #4859).
