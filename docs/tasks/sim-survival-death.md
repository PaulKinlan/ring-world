---
id: sim-survival-death
title: "Black out, wake at camp, one dropped pack with a marker"
milestone: M5
wave: 49
package: packages/sim
owns:
  - docs/tasks/sim-survival-death.md
  - packages/sim/src/survival-death/**
  - packages/sim/src/index.ts  # additive re-export only
depends_on: [sim-survival-camps, sim-survival-pacing]
critical_path: false
size: M
design: [27-survival.md, 75-survival-mode.md, 22-multiplayer.md]
---

## Goal

Death as decided (SM2): at zero health you black out and wake at your wake point with needs at about two thirds. Carried items (not worn gear) become one dropped pack at the place you fell, marked, kept until fetched; a new death replaces the old pack. In shared worlds only the owner can open it.

## Consumes

- `wakePointOf` from `sim-survival-camps`
- `SurvivalState.needsRespawn` from the needs model

## Produces

- `DroppedPack { id; owner; pos: RingPos; items; createdS }` in the world snapshot
- `dropPackOnDeath(world)`, `pickUpDroppedPack(world, playerId): boolean`
- View message field `droppedPack?: { pos: RingPos }` for compass and map markers
- obs event `survival.death` with cause (`thirst | hunger | cold | air | fall | hazard`) and address

## Steps

1. Tests first: die, wake at camp, pack at death place with the carried items, worn gear kept; second death replaces the first pack; pick up restores items within pack limits.
2. Owner check for shared worlds.
3. Remove the respawn-in-place path from the sim side.

## Definition of done

- `pnpm check` passes.
- No allocation per tick when no one is dying.
- Switched on behind `?flags=survival` where it has a visible effect; log in `docs/log/`.

## Out of scope

- Black-out screen and marker drawing: `ui-survival-cues`, `web-survival-start`.
