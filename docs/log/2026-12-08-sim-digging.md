# 2026-12-08 — `sim-digging` (`#529`)

Tool / model: Antigravity (`gemini-4-neon`), swarm worker `waterfalls`.
Issue: `#529` (`[sim-digging] Player dig/place raycast, brush modes, edit log, and volume persistence hook`)
Spec: `docs/tasks/sim-digging.md`
Design: `docs/design/10-digging-and-building.md`
Branch: `antigravity/feat-529-sim-digging`
PR: `#536`

## Status

Ready for review — upstream `#515` (`m2-digging-volume`, PR `#509`) merged to `main`; merged `origin/main`, deleted the temporary local mirror (`volume-mirror.ts`), swapped all imports directly to `@arcward/worldgen`, and wired `survey/system.ts` to cast through `getActiveDigVolume(world)?.store`. Worker digging messages (`MainToSim`/`SimToMain` additions in `@arcward/core`) remain cleanly decoupled for a separate additive `contract-digging` PR (zero edits to `packages/core` or `packages/worldgen` here).

## What was implemented

1. **`packages/sim/src/digging/raycast.ts`**:
   - `digRaycastView(ctx, store, view, maxReachM = MAX_DIG_REACH_M)` casts along the view ray via `@arcward/worldgen`'s `raycastVolume` (falling back to `raycastGround` when untouched), clips hits to the ring width band `[-widthM/2, +widthM/2]`, and computes `digAnchor`, `placeAnchor`, `material`, and `hitFoundation`.
2. **`packages/sim/src/digging/edit-log.ts`**:
   - `DigEditLog` with bounded history (`DEFAULT_MAX_EDIT_HISTORY = 128`), pre-edit packed chunk backups for exact chunk-restoring `undoLastEdit` (removing chunks that were newly created by the undone edit so `byteLength` returns cleanly to `0`), deterministic `replayEdits`, `exportDigSnapshot` (sorted `VolumeChunkKey` order), and atomic `importDigSnapshot` (validates and stages into a fresh `VolumeStore` first so invalid/tampered buffers throw `RangeError` without mutating live world state).
3. **`packages/sim/src/digging/state.ts`**:
   - Lazy per-`World` `DiggingState` gated by `DIGGING_FLAG = 'digging'` — allocates zero `VolumeStore` chunks while disabled or untouched.
   - Brush parameter clamping (`radiusM` in `[0.5, 8.0]` m, `strength` in `[0.05, 1.0]`, non-finite rejection, `foundation` fill-material rejection).
   - Tracks `attachedGround: Ground | null` with immediate `setPlayerGround(world, null)` detachment on disable (`setWorldDigging(world, false)`) and ring switches (`ensureDigStore`).
   - Dirty-chunk queue with 6-connected face-adjacent ghost-apron neighbors (`recordDirtyChunks` / `drainDirtyChunks`) wrapping `cs` around `tilesAround0 * 4`.
4. **`packages/sim/src/digging/system.ts`**:
   - Auto-discovered `System` (`name: 'digging'`, `order: 105`, strictly before `player` at `order: 110`).
   - Zero-allocation idle fast path when digging is off or no chunks are edited; binds `setPlayerGround(world, groundWithVolume(...))` before capsule stepping whenever edited chunks exist, and detaches back to `null` (`defaultGroundForRing`) when cleared, undone to `0` chunks, disabled, or when the ring changes.
   - Public operations (`applyDigOp`, `applyDigAtView`, `undoWorldDig`, `exportWorldDigSnapshot`, `importWorldDigSnapshot`) enforcing reach (`<= MAX_DIG_REACH_M = 16 m`, allowing `DIG_ANCHOR_OFFSET_M` inward margin for verified raycast hits in `applyDigAtView`), cadence (`MIN_DIG_CADENCE_TICKS = 4` ticks = `66.7 ms`, max 15 edits/s), and `obs` telemetry (`dig.apply`, `dig.hitFoundation`, `dig.undo`, `dig.dirtyChunks`, `dig.applyMs`).
5. **`packages/sim/src/survey/survey.ts`, `packages/sim/src/survey/system.ts`, & `packages/sim/src/index.ts`**:
   - Added optional 4th parameter `volumeStore?: VolumeStore | null` on `surveyViewWithHit` and `surveyView` (delegates to `@arcward/worldgen`'s `raycastVolume` only when `volumeStore && volumeStore.editedChunkCount > 0`; untouched path unchanged).
   - Wired `survey/system.ts` to pass `getActiveDigVolume(world)?.store ?? null` (O(1) null when digging is off or untouched).
   - Exported the digging runtime APIs additively from `@arcward/sim`.
6. **`packages/sim/src/digging/digging.test.ts`**:
   - 13 tests exercising the real `@arcward/worldgen` volume store: auto-discovery ordering (`digging` before `player`), zero-alloc untouched guard & idle tick budget, `digRaycastView` / `surveyView` / live `survey` system tick inside carved pits, brush clamping / foundation-fill blocking / reach & cadence guards, `applyDigAtView` near `MAX_DIG_REACH_M`, disable/re-enable & ring-switch `volumeGround` detachment/re-attachment without intermediate ticks, `dig`/`fill`/`flatten`/`smooth` across chunk edges and `ts0 = 0`, foundation clamping, capsule descent into a dug pit, capsule walking smoothly beneath a filled overhang without snapping onto the roof, exact undo back to `byteLength === 0`, deterministic replay + snapshot round-trip + corrupt buffer rejection, and `presets.great` `ts0 = tilesAround0 - 1` wrapping.

## Measurements & Checks (against real `@arcward/worldgen`)

Measured locally on macOS (Apple Silicon, Node 22 + Vitest 5.1.0):

- `digging.tick` idle (flag on, untouched): **0.23 µs/tick** (budget `<= 10 µs`, CI 10× cap `<= 100 µs`).
- `dig apply` warm chunk (`r = 2 m` fill): **0.35 ms** (budget `<= 2.5 ms`, CI 10× cap `<= 25 ms`).
- `dig apply` cold multi-chunk allocation across `ts0 = 0` (`r = 3 m` dig): **10.02 ms**.
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/sim typecheck`: PASS (`0` errors).
- `pnpm --filter @arcward/sim lint`: PASS (`55` files, `0` issues).
- `pnpm --filter @arcward/sim test`: PASS (**17/17** files, **126/126** tests across Node + Chromium `worker.browser.test.ts`, 1 skipped capture script, in `5.81 s`).
- `TURBO_SCM_BASE=origin/main pnpm check --concurrency=3`: verified across `@arcward/sim` and `@arcward/web`.
