---
id: sim-digging
title: "Player dig/place raycast, brush modes, edit log, and volume persistence hook"
milestone: M2
wave: 11
package: packages/sim
owns:
  - packages/sim/src/digging/**
  - packages/sim/src/player/system.ts   # active VolumeStore Ground attachment only
  - packages/sim/src/survey/survey.ts   # raycastVolume hook when edited volume exists
  - packages/sim/src/survey/system.ts   # pass active VolumeStore into surveyView only
  - packages/sim/src/worker.ts          # digging message cases only
  - packages/sim/src/index.ts           # additive digging exports only
depends_on: [m2-digging-volume, player-controller, survey-pointer]
critical_path: true
size: M
design:
  - 10-digging-and-building.md
  - 05-architecture.md
  - 08-performance-and-observability.md
  - 20-core-loop.md
  - 21-player-movement-and-camera.md
  - 22-multiplayer.md
---

## Goal

Wire editable terrain volumes into the simulation worker behind `?flags=digging` so the
player can aim a dig/place raycast from their camera pose, stamp brush edits (`dig`, `fill`,
`flatten`, `smooth`) through `@arcward/worldgen`'s sparse volume store, walk and survey
across carved shafts, overhangs and the unbreakable ring foundation, undo or replay a
deterministic sparse edit log, and export/import packed chunk snapshots for persistence
(`10-digging-and-building.md`, `22-multiplayer.md`). Untouched `/r/...` views allocate zero
chunks and pay zero steady-state tick cost.

## Consumes

- From `@arcward/core`: `RingPos`, `RingSpec`, `MaterialId`, `Ground`, `INPUT_BUTTONS`,
  `SurveyResult`, `MainToSim`, `SimToMain`, `normalisePos`, `deltaPosS` (plus shared worker
  digging messages added via a small separate `contract-digging` PR before cross-worker
  wiring merges).
- From `@arcward/worldgen` (`m2-digging-volume`): `VOLUME_CHUNK_VOXELS`, `VOLUME_VOXEL_M`,
  `VolumeChunkKey`, `VolumeBrushOp`, `VolumeEditResult`, `VolumeStore`,
  `createVolumeStore`, `sampleVolumeInto`, `foundationHeightAt`, `groundWithVolume`,
  `raycastVolume`.
- From `packages/sim`: `System`, `World`, `View` (`core/types.ts`), `TICK_HZ`
  (`core/sim.ts`), `setPlayerGround`, `defaultGroundForRing` (`player/system.ts`),
  `viewDirection`, `sectorNameAt` (`survey/arch.ts`), `surveyView` (`survey/survey.ts`),
  `sharedRingContext` (`water/state.ts`), and `@arcward/obs` metrics (`obs`).

## Produces

- `packages/sim/src/digging/state.ts`:
  - Lazy per-`World` digging runtime (`getDiggingState`, `setWorldDigging`, `diggingEnabled`),
    allocating a `VolumeStore` only when `?flags=digging` is enabled on a full `RingSpec`
    and an edit or snapshot load runs (switching rings or disabling clears dirty chunk state).
  - Active tool configuration (`DigBrushTool`: `kind: 'dig' | 'fill' | 'flatten' | 'smooth'`,
    `radiusM`, `strength`, `fillMaterial`), clamping `radiusM` and `strength` safely,
    blocking `ctx.materialIds.foundation` as a player fill material, and enforcing reach
    (`MAX_DIG_REACH_M`) and edit cadence bounds.
- `packages/sim/src/digging/raycast.ts`:
  - `digRaycastView(ctx, store, view, maxReachM): DigRayHit`: casts from `view.pos` along
    `viewDirection(view.yaw, view.pitch)` clipped to the ring width band using
    `raycastVolume`, returning hit `RingPos`, distance, material id, whether foundation was
    hit (`hitFoundation`), and suggested placement/dig anchor offset along the surface.
- `packages/sim/src/digging/edit-log.ts`:
  - Deterministic sparse edit log (`DigEditLog`, `DigEditEntry` carrying sequential `seq`,
    `tick`, and `VolumeBrushOp` + touched `VolumeChunkKey[]`) with bounded history depth,
    exact `undoLastEdit()` / `replayEdits()` support (restoring prior packed chunk bytes so
    fully reverted chunks auto-prune back to `byteLength === 0`), and persistence snapshot
    hooks (`exportDigSnapshot()`, `importDigSnapshot()`) emitting versioned `packChunk` /
    `unpackChunk` chunk buffers ready for OPFS local saves or M4 `/w/<ring>/...` Durable
    Object replication (`22-multiplayer.md`).
- `packages/sim/src/digging/system.ts`:
  - Auto-discovered `System` (`name: 'digging'`, ordered before `'player'` so
    `setPlayerGround(world, groundWithVolume(ctx, store))` stays synchronized before capsule
    stepping, and updating `surveyView` to cast through `raycastVolume` whenever edited chunks
    exist).
  - Emits `obs` counters and histograms (`dig.apply`, `dig.hitFoundation`, `dig.undo`,
    `dig.dirtyChunks`) plus compact dirty chunk key notifications so downstream
    `m2-digging-mesh` can remesh touched chunks and their 1-voxel ghost-apron neighbours off
    the main thread.
- `packages/sim/src/worker.ts` & `packages/sim/src/index.ts`:
  - Message handlers (`setDigBrush`, `applyDigBrush`, `undoDig`, `loadDigSnapshot`, and
    outbound `digDirty` / `digSnapshot` state), plus public exports from
    `packages/sim/src/index.ts`.

## Steps

1. **Tests first** (`packages/sim/src/digging/digging.test.ts`, Node):
   - Zero allocation & zero-cost guard: when `?flags=digging` is off or no edits have been
     made, `digging.tick` runs in `< 1 µs`, leaves `editedChunkCount === 0` / `byteLength === 0`,
     and preserves `defaultGroundForRing`.
   - Raycast & brush tools: `digRaycastView` misses sky past reach, hits untouched ground,
     hits inside a carved shaft/overhang wall via `raycastVolume`, and rejects edits beyond
     `MAX_DIG_REACH_M` or non-finite inputs.
   - `dig`, `fill`, `flatten`, and `smooth` execution: stamps across chunk edges and across
     `ts0 = 0`, forbids `ctx.materialIds.foundation` fills, sets `hitFoundation` when digging
     the sculpted ring floor, and keeps the player's capsule (`stepCapsule`) walking down into
     dug pits and beneath carved overhangs via `groundWithVolume`.
   - Edit log & persistence hook: sequential `apply` + `undoLastEdit` restores exact base
     field and prunes `byteLength` back to `0`; `exportDigSnapshot` → fresh world
     `importDigSnapshot` reproduces identical `sampleVolumeInto`, `groundWithVolume`, and
     `raycastVolume` results; invalid/tampered snapshots throw `RangeError` cleanly without
     corrupting state.
   - Determinism & `tick` budget check: repeated deterministic sequences produce identical logs
     and snapshots; steady-state idle ticks and single-edit ticks record timing metrics and
     stay within `10×` budget per `AGENTS.md` rule 9.
2. Implement `packages/sim/src/digging/{state,raycast,edit-log,system}.ts` and unit tests.
3. Wire `setPlayerGround` / `surveyView` volume integration in `player/system.ts`,
   `survey/survey.ts`, and `survey/system.ts` (zero change when untouched).
4. Add worker protocol handling in `packages/sim/src/worker.ts` and export the clean public
   API in `packages/sim/src/index.ts` (land any shared `MainToSim` / `SimToMain` additions in
   a separate `contract-digging` PR first).
5. Ensure end-to-end execution behind `?flags=digging` with `m2-digging-mesh` in the deployed
   app and record measurements in `docs/log/YYYY-MM-DD-sim-digging.md`.

## Definition of done

- All `@arcward/sim` tests (`pnpm test sim`), `node tools/check/src/cli.ts`, `biome check`,
  and `@arcward/sim` `tsc --noEmit` pass with zero errors or warnings.
- Idle tick with digging flag on and `0` edits adds `<= 0.01 ms` p95 (`<= 0.1 ms` CI cap);
  single-brush `apply` stays within sim tick headroom (`<= 2.5 ms` p95) and never blocks
  steady-state frame pacing.
- Reverted excavations prune back to `0` edited chunks / `0 B` (`byteLength === 0`).
- `/r/...` untouched sessions allocate zero volume chunks and behave identically to M1.
- Switched on behind `?flags=digging` (reusing/coordinating with the `?flags=digging` toggle)
  and verified on the Cloudflare preview URL alongside `m2-digging-volume` and
  `m2-digging-mesh`.

## Out of scope

- Sparse SDF storage, foundation datum function, binary chunk codec, `groundWithVolume`, and
  `raycastVolume` implementations (`m2-digging-volume`).
- Surface Nets volume meshing, `DiggingPass` shaders, terrain cutout masks, and GPU upload
  pools (`m2-digging-mesh`).
- Shared `@arcward/core` `MainToSim` / `SimToMain` / `INPUT_BUTTONS` / `BUDGETS` additions
  (separate tiny `contract-digging` PR).
- OPFS browser save adapter (`app-digging-store`), UI brush picker HUD, and multiplayer
  Durable Object edit replication (`22-multiplayer.md`, M4).
- Cosmetic dig debris particles, dust puffs, camera shake, and digging audio feedback
  (render/audio follow-ups).
