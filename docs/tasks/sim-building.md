---
id: sim-building
title: "Opt-in M4-C snap-grid modular building validation, enclosed-shelter detection, and SoA render buffer (#1370)"
milestone: M4
wave: 20
package: packages/sim
owns:
  - docs/tasks/sim-building.md
  - packages/sim/src/building/**
  - packages/sim/src/index.ts        # additive re-exports strictly between ./artifacts/ and ./cairns/
depends_on: []
critical_path: false
size: M
design:
  - 10-digging-and-building.md
  - 27-survival.md
  - 2026-12-09-future-milestones.md
---

## Goal

Add the opt-in **Wave M4-C Modular Building simulation** (`?flags=building`) per
`docs/design/10-digging-and-building.md`, `27-survival.md`, and paired with
`render-building` (`#1366`). Strictly dormant (`active === false`, zero per-tick cost)
when `?flags=building` is inactive.

## Contract (`packages/sim/src/building/**`, exported via `@arcward/sim`)

- Flag & limits (`packages/sim/src/building/types.ts`):
  - `BUILDING_FLAG = 'building'`
  - `BUILDING_PART_KINDS = ['timber-beam', 'stone-wall', 'roof-slate', 'alloy-strut', 'shelter-beacon']`
  - `BUILDING_PART_KIND_ID` (`{ 'timber-beam': 0, 'stone-wall': 1, 'roof-slate': 2, 'alloy-strut': 3, 'shelter-beacon': 4 }`)
  - `BUILDING_MAX_PARTS = 512`, `BUILDING_GRID_M = 2.0`, `BUILDING_STEP_H_M = 1.5`, `MAX_BUILDING_PLACE_REACH_M = 28`
  - `BUDGET_BUILDING_TICK_MS = 0.2`
- Structural zero-copy `BuildingPartInstanceBuffer` SoA for `render-building` (`#1366`):
  - `capacity`, `count`
  - `ts0: Float64Array`, `s: Float32Array`, `u: Float64Array`, `h: Float32Array`
  - `yawRad: Float32Array`, `partKindId: Uint8Array`
  - `scaleX: Float32Array`, `scaleY: Float32Array`, `scaleZ: Float32Array`
  - `enclosed: Uint8Array` (`0 | 1`), `patina: Float32Array` (`[0, 1]`), `seed: Uint32Array`
- Placement validation & shelter detection:
  - `snapBuildingGridPos`, `validateBuildingPlacement` (slope `<= 40°`, reach `<= 28 m`,
    grounded/adjacent-part structural support, overlap collision, finite guards)
  - `RingBuildingLog`, `placeWorldBuildingPart`, `removeWorldBuildingPart`
  - `detectEnclosedShelter` returning `{ sheltered: boolean; shelterCenter: RingPos | null; radiusM: number; wallCount: number; roofCount: number }`
  - Deterministic JSON snapshot codec (`exportWorldBuildingSnapshot` / `importWorldBuildingSnapshot`)
  - Auto-discovered `building/system.ts` (`order: 234`).
