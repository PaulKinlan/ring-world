---
id: sim-fauna
title: "Local boid steering, terrain-conforming locomotion, and herd range simulation behind ?flags=fauna"
milestone: M3
wave: 17
package: packages/sim
owns:
  - packages/sim/src/fauna/**
depends_on:
  - sim-core
  - player-controller
  - worldgen-fauna
  - worldgen-ecology-grid
critical_path: false
size: M
design:
  - 01-physics-and-scale.md
  - 08-performance-and-observability.md
  - 12-living-world.md
---

## Goal

Run lightweight local Layer-5 creature simulation inside `< 400 m` of the player behind `?flags=fauna` (plan `2026-12-09-future-milestones.md` Wave M3-B, decisions `2026-12-08-life-native-to-the-ring`, `2026-12-08-creatures-procedural-first`, and `2026-12-08-seasons-and-migrations`). Draws baseline herd/flock anchors deterministically from `worldgen-fauna` (modulated by seasonal phase and optional `worldgen-ecology-grid`), materializes individual creatures within `400 m` into zero-allocation typed SoA buffers, steps non-combat boid flocking / curiosity / flee / roost steering with terrain-, water-, and air-conforming locomotion across `s = 0` great-ring seams, and leaves default worlds at zero overhead when the flag is off.

## Consumes

- From `@arcward/core` (existing, zero changes): `Ground`, `RingPos`, `RingSpec`, `TILE_BASE_M`, `deltaPosS`, `floorMod`, `tilesAround`.
- From `@arcward/worldgen` (`worldgen-fauna` & `worldgen-ecology-grid`): `FAUNA_CELL_SIZE_M`, `FAUNA_FLAG`, `FaunaBodyPlan`, `FaunaCatalog`, `FaunaSpecies`, `HerdTile`, `generateFaunaCatalog`, `placeFaunaCell`, `EcologyGrid`.
- From `@arcward/light` (existing): `lightAtInto` / `lightAt` (solar elevation driving `'diurnal'` / `'crepuscular'` / `'nocturnal'` roosting transitions).
- From `@arcward/obs` (existing): `obs.event` (low-frequency catalog init & scatter transitions only; never per-tick or raw coordinates).
- From `@arcward/perfkit` (existing devDep): `measureBudget`.

## Produces

- Auto-discovered sim system in `packages/sim/src/fauna/system.ts` (`name: 'fauna'`, `order: 228`, O(1) no-op unless `?flags=fauna` is active).
- Zero-allocation typed SoA creature buffer & runtime state in `packages/sim/src/fauna/{types,steering,state}.ts`:
  - `SIM_FAUNA_FLAG = 'fauna'`
  - `FAUNA_ACTIVE_RADIUS_M = 400`
  - `FAUNA_DESPAWN_RADIUS_M = 460`
  - `FAUNA_MAX_CREATURES = 192`
  - `FAUNA_BEHAVIOR_ID` (`'graze' | 'roam' | 'flee' | 'curious' | 'roost' | 'swim' | 'glide' | 'burrow' | 'patrol'`)
  - `FaunaCreatureBuffer`: fixed-capacity typed SoA (`ts0: Float64Array`, `s: Float32Array`, `u: Float64Array`, `h: Float32Array`, `velS: Float32Array`, `velU: Float32Array`, `velH: Float32Array`, `yawRad: Float32Array`, `gaitPhase: Float32Array`, `speciesId: Uint16Array`, `behaviorId: Uint8Array`, `herdIndex: Uint16Array`, `seed: Uint32Array`) updated in-place every tick via uniform spatial-hash neighbor buckets (O(1) neighbors per creature).
  - `faunaEnabled(world)`, `getFaunaState(world)`, `stepFauna(world, dtS)`, `setFaunaGroundProvider(world, ground)`, `setFaunaEcologyProvider(world, ecology)`, `triggerFaunaScatter(world, originPos, radiusM)`.
- Additive alphabetical re-exports in `packages/sim/src/index.ts`.

## Steps

1. Write unit & budget tests first (`packages/sim/src/fauna/fauna.test.ts`):
   - Flag-off strict dormancy (`getFaunaState === null`, `0` allocations, `< 0.01 ms` overhead).
   - Auto-discovery via `discoverSystems()` (`order: 228`), deterministic seeding across ticks, and zero non-finite state under `NaN`/`Infinity` inputs or invalid ring specs.
   - Boid & non-combat reaction invariants: fast/approaching player triggers `'flee'` velocity away from player (`'burrower'` ducks); still/calm player draws gentle `'curious'` orientation without combat.
   - Habitat locomotion conformance: `'grazer'`/`'burrower'`/`'construct'` stay above water (`h >= waterLevelM`) on terrain ground; `'shoaler'` stays underwater (`h < waterLevelM`); `'glider'` stays airborne (`h - max(groundH, waterLevelM) >= 15 m`).
   - Seam wrap across `s = 0` on Great Rings (`9.6e11 m`) and active `400 m` hysteresis spawn/despawn.
   - CPU tick budget via `measureBudget` (`@arcward/perfkit`): `< 0.4 ms/tick` real (`< 4.0 ms` Rule-9 CI 10x cap) at populated creature capacity.
2. Implement `packages/sim/src/fauna/{types,steering,state,system}.ts` and additive re-exports in `packages/sim/src/index.ts`.
3. Verify `node tools/check/src/cli.ts`, `@arcward/sim` `typecheck`, `lint`, and `vitest run` + `@arcward/web build`.

## Definition of done

- `node tools/check/src/cli.ts` passes (`layers, imports, determinism, task files, wgsl`).
- `@arcward/sim` `typecheck`, `lint`, and `vitest run` pass with `stepFauna < 0.4 ms/tick` verified via `measureBudget` and logged in `docs/log/YYYY-MM-DD-sim-fauna.md`.
- Strictly behind `?flags=fauna` (`O(1)` inert when off), zero `packages/core` or `pnpm-lock.yaml` edits.

## Out of scope

- GPU-instanced procedural meshes & vertex-cycle shaders (`render-fauna`, Wave M3-B).
- Procedural bird/insect/herd AudioWorklet calls (`audio-fauna`, Wave M3-B).
- Combat, taming, hunting drops, or persistent individual creature saves (survival milestones).
