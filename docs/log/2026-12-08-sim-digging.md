# 2026-12-08 — `sim-digging` (`#529`)

Tool / model: Antigravity (`gemini-4-neon`), swarm worker `waterfalls`.
Issue: `#529` (`[sim-digging] Player dig/place raycast, brush modes, edit log, and volume persistence hook`)
Spec: `docs/tasks/sim-digging.md`
Design: `docs/design/10-digging-and-building.md`
Branch: `antigravity/feat-529-sim-digging`
Draft PR: `#536`

## Status

Staged in **DRAFT** behind `?flags=digging` while upstream `#515` (`m2-digging-volume`, PR `#509`) finishes. Uses an isolated temporary local mirror (`packages/sim/src/digging/volume-mirror.ts`) matching `docs/tasks/m2-digging-volume.md` verbatim. As soon as `#515` merges to `main`, merge `origin/main`, delete `volume-mirror.ts`, swap imports to `@arcward/worldgen`, wire `worker.ts` once the separate additive `contract-digging` PR lands in `@arcward/core`, re-run `pnpm check`, and mark PR `#536` ready.

## What was implemented

All changes stay strictly inside `docs/tasks/sim-digging.md`'s `owns`:

1. **`packages/sim/src/digging/volume-mirror.ts`** *(temporary mirror — delete when `#515` merges)*:
   - Mirrors the `@arcward/worldgen` sparse editable volume API (`VOLUME_CHUNK_VOXELS = 16`, `VOLUME_VOXEL_M = 1`, `VOLUME_BAND_M = 2`, `VOLUME_MATERIAL_INHERIT = 0xff`, `VOLUME_CHUNK_FORMAT_VERSION = 1`, `VolumeChunkKey`, `VolumeSample`, `VolumeBrushOp`, `VolumeEditResult`, `VolumeStore`, `chunkKeyAt`, `quantiseSdf`, `dequantiseSdf`, `foundationHeightAt`, `createVolumeStore`, `sampleVolumeInto`, `groundWithVolume`, `raycastVolume`).
   - Wraps chunk indices cleanly across `ts0 = 0` / `tilesAround0 - 1` (`presets.small` through `presets.great`), caches per-column `(cs, cu)` heights, and clamps every brush edit to the unbreakable foundation envelope.
2. **`packages/sim/src/digging/raycast.ts`**:
   - `digRaycastView(ctx, store, view, maxReachM = MAX_DIG_REACH_M)` casts along the view ray via `raycastVolume` (falling back to `raycastGround` when untouched), clips hits to the ring width band `[-widthM/2, +widthM/2]`, and computes `digAnchor`, `placeAnchor`, `material`, and `hitFoundation`.
3. **`packages/sim/src/digging/edit-log.ts`**:
   - `DigEditLog` with bounded history (`DEFAULT_MAX_EDIT_HISTORY = 256`), pre-edit packed chunk backups for exact chunk-restoring `undoLastEdit` (removing chunks that were newly created by the undone edit so `byteLength` returns cleanly to `0`), deterministic `replayEdits`, `exportDigSnapshot` (sorted `VolumeChunkKey` order), and atomic `importDigSnapshot` (validates and stages into a fresh store first so invalid/tampered buffers throw `RangeError` without mutating live world state).
4. **`packages/sim/src/digging/state.ts`**:
   - Lazy per-`World` `DiggingState` gated by `DIGGING_FLAG = 'digging'` — allocates zero `VolumeStore` chunks while disabled or untouched.
   - Brush parameter clamping (`radiusM` in `[0.5, 8.0]` m, `strength` in `[0.05, 1.0]`, non-finite rejection, `foundation` fill-material rejection).
   - Dirty-chunk queue with 6-connected face-adjacent ghost-apron neighbors (`recordDirtyChunks` / `drainDirtyChunks`) wrapping `cs` around `tilesAround0 * 4`.
5. **`packages/sim/src/digging/system.ts`**:
   - Auto-discovered `System` (`name: 'digging'`, `order: 105`, strictly before `player` at `order: 110`).
   - Zero-allocation idle fast path when digging is off or no chunks are edited; binds `setPlayerGround(world, groundWithVolume(...))` before capsule stepping whenever edited chunks exist, and detaches back to `null` (`defaultGroundForRing`) when cleared, undone to `0` chunks, disabled, or when the ring changes.
   - Public operations (`applyDigOp`, `applyDigAtView`, `undoWorldDig`, `exportWorldDigSnapshot`, `importWorldDigSnapshot`) enforcing reach (`<= MAX_DIG_REACH_M = 16 m`, allowing `DIG_ANCHOR_OFFSET_M` inward margin for verified raycast hits in `applyDigAtView`), cadence (`MIN_DIG_CADENCE_TICKS = 4` ticks = `66.7 ms`, max 15 edits/s), and `obs` telemetry (`dig.apply`, `dig.hitFoundation`, `dig.undo`, `dig.dirtyChunks`, `dig.applyMs`).
6. **`packages/sim/src/survey/survey.ts` & `packages/sim/src/index.ts`**:
   - Added optional 4th parameter `volumeStore?: VolumeStore | null` on `surveyView` (delegates to `raycastVolume` only when `volumeStore && volumeStore.editedChunkCount > 0`; untouched path unchanged).
   - Exported the digging runtime APIs additively from `@arcward/sim`.
7. **`packages/sim/src/digging/digging.test.ts`**:
   - 13 tests covering auto-discovery ordering (`digging` before `player`), zero-alloc untouched guard & idle tick budget, `digRaycastView` & `surveyView` inside carved pits, brush clamping / foundation-fill blocking / reach & cadence guards, `applyDigAtView` near `MAX_DIG_REACH_M`, disable/re-enable & ring-switch `volumeGround` detachment/re-attachment without intermediate ticks, `dig`/`fill`/`flatten`/`smooth` across chunk edges and `ts0 = 0`, foundation clamping, capsule descent into a dug pit, capsule walking smoothly beneath a filled overhang without snapping onto the roof, exact undo back to `byteLength === 0`, deterministic replay + snapshot round-trip + corrupt buffer rejection, and `presets.great` `ts0 = tilesAround0 - 1` wrapping.

## Measurements & Checks

Measured locally on macOS (Apple Silicon, Node 22 + Vitest 5.1.0):

- `digging.tick` idle (flag on, untouched): **0.24 µs/tick** (budget `<= 10 µs`, CI 10x cap `<= 100 µs`).
- `dig apply` warm chunk (`r = 2 m` fill): **0.37–0.68 ms** (budget `<= 2.5 ms`).
- `dig apply` cold chunk allocation across `ts0 = 0` (`r = 3 m` dig, mirror column init): **6.71–8.98 ms** (CI 10x cap `<= 25 ms`; temporary mirror path, replaced by `@arcward/worldgen` once `#515` lands).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/sim typecheck`: PASS (`0` errors).
- `pnpm --filter @arcward/sim lint`: PASS (`51` files, `0` issues).
- `pnpm --filter @arcward/sim test`: PASS (**16/16** files, **115/115** tests across Node + Chromium `worker.browser.test.ts`, 1 skipped capture script).
- `pnpm --filter @arcward/web typecheck && pnpm --filter @arcward/web lint`: PASS (`90` files, `0` issues).

## Follow-ups before marking PR `#536` ready

1. Wait for `#515` (`m2-digging-volume`, PR `#509`) to merge to `main`, then merge `origin/main`, delete `packages/sim/src/digging/volume-mirror.ts`, and swap imports to `@arcward/worldgen`.
2. Coordinate or land the tiny additive `contract-digging` PR in `packages/core` for `MainToSim` / `SimToMain` worker digging messages (`digApply`, `digBrush`, `digUndo`, `digLoadSnapshot`, `digSnapshot` / `digDirtyChunks` / `digResult`) and wire them in `packages/sim/src/worker.ts` (including passing `getActiveDigVolume(world)?.store` into `worker.ts`'s `surveyView` call).
3. Re-run `pnpm check` and mark PR `#536` ready for review once `main-red` `#549` is closed and upstream deps have merged.
