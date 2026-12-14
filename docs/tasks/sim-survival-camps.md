---
id: sim-survival-camps
title: "Camps as wake points, stores and the safe place to stop"
milestone: M5
wave: 48
package: packages/sim
owns:
  - docs/tasks/sim-survival-camps.md
  - packages/sim/src/survival-camps/**
  - packages/sim/src/index.ts  # additive re-export only
depends_on: [content-survival-items]
critical_path: false
size: M
design: [27-survival.md, 75-survival-mode.md, 10-digging-and-building.md, 48-keep-your-world.md]
---

## Goal

A camp is a fire plus a lean-to (or any built enclosure with a hearth) that the player sets as their wake point. It stores items, speeds health recovery, warms you, and is where the game suggests stopping at night (SM4). One active wake point per player per ring; older camps stay as stores.

## Consumes

- Built shelter enclosure warmth (`SURVIVAL_BUILDING_ENCLOSURE_EVENT`, #3334)
- `loadSurvivalItems` from `@arcward/content`
- Save registry rules (design 48): new storage is registered

## Produces

- `makeCamp(world, pos): CampId | null` (needs fire kit and lean-to materials, or a built hearth)
- `setWakePoint(world, campId)`, `wakePointOf(world): RingPos` (arrival point if no camp)
- `campStore(world, campId)` as a pack-shaped store
- `timeToDawnS(spec, nowS, pos): number` for the stop suggestion
- obs event `survival.camp_made` with the address and minutes since survival started

## Steps

1. Tests first: make camp, set wake point, store and take items, save and reload.
2. Camp state in the world snapshot; one registered save entry.
3. Warmth and recovery bonus inside a camp's radius.

## Definition of done

- `pnpm check` passes.
- Camp lookup under 0.02 ms per tick with 50 camps.
- Switched on behind `?flags=survival` where it has a visible effect; log in `docs/log/`.

## Out of scope

- Waking after death: `sim-survival-death`. The menu prompt: `web-survival-start`.
