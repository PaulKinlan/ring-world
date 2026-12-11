---
id: sim-signal-fires
title: "Fires as records that burn as a function of time"
milestone: ideas
wave: 27
package: packages/sim
owns:
  - packages/sim/src/signal-fires/**
depends_on: []
critical_path: false
size: M
design: [52-signal-fires-on-the-arch.md]
---

## Goal

The sim can light a fire at a place, feed it, and answer "which fires are alight near here, and on the whole ring, at time t" without ticking.

Idea G2 (Signal fires on the arch). Flag-only (`?flags=signal-fires`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The record and storage pattern of `packages/sim/src/cairns`; ring coordinates from `@arcward/core`.

## Produces

- `lightFire(pos, nowS)`, `feedFire(id, nowS)`, `firesAlight(nowS)`, `firesNear(pos, radiusM, nowS)`; `isAlight(fire, tS)` pure.
- Limits from design 52 enforced here.
- Sim messages for these, added to the sim's own message set (an additive `contract` pull request if they must live in `packages/core`).

## Steps

1. Tests first: a fire is alight for exactly its burn time; feeding caps at 24 h; the fourth fire is refused; determinism under replay.
2. Build with local storage through the existing store pattern.

## Definition of done

Tests pass; sim tick cost with 1,000 fires on a ring is under 0.05 ms.

## Out of scope

Drawing; sharing.
