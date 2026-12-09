# 2026-12-09 — Fix #1690: `sim/digging` lazy store allocation, runtime op.kind, cadence, and degenerate-ring guards

**Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
**Issue:** #1690
**Branch:** `antigravity/fix-1690-sim-digging-guards`

## What changed
- **`packages/sim/src/digging/system.ts`**:
  - Added `syncRingWithoutAlloc()` so `applyDigAtView()`, `applyDigOpInternal()`, `undoWorldDig()`, and `importWorldDigSnapshot()` no longer eagerly allocate `VolumeStore` on sky misses (`reason: 'no-hit'`), rejected/cadence/out-of-reach ops, cross-ring undos, or invalid/empty snapshots (`importWorldDigSnapshot` now stages and validates via `stageDigSnapshot()` before allocating or mutating live state).
  - Rejected unknown/malformed runtime `op.kind` cleanly (`reason: 'invalid-op'`) before touching `DigEditLog`.
  - Guarded `!Number.isFinite(world.tick)` in cadence throttling so `NaN` ticks cannot bypass `MIN_DIG_CADENCE_TICKS` or poison `rt.lastEditTick`.
  - Extended disabled-flag teardown in `system.tick()` to reset stale `log`, `ring`, and `lastEditTick` alongside `store`/`dirty`/`attachedGround`.
- **`packages/sim/src/digging/edit-log.ts`**:
  - Added explicit `default` `RangeError` in `cloneOp()` for unknown runtime `op.kind`.
  - Extracted `stageDigSnapshot()` and `commitStagedDigSnapshot()` (reused by both `importDigSnapshot()` and `importWorldDigSnapshot()`).
- **`packages/sim/src/digging/raycast.ts`**:
  - Guarded degenerate `RingSpec` (`circumferenceM <= 0` or `widthM <= 0` or non-finite) before `normalisePos()` and rejected non-finite/negative `rawHit.distM`.
- **`packages/sim/src/digging/state.ts`**:
  - Guarded `nCs <= 0` / non-finite in `recordDirtyChunks()`.
- **`packages/sim/src/digging/digging.test.ts`**:
  - Added regression tests covering lazy `VolumeStore` preservation across missed sky rays, rejected ops, invalid/empty snapshots, and cross-ring undos; `NaN` tick cadence protection; degenerate `RingSpec` in `digRaycastView`/`recordDirtyChunks`; and `RangeError` on unknown `op.kind` in `DigEditLog.applyEdit()`.

## Verification & measurements
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/sim exec tsc --noEmit`: PASS.
- `biome check packages/sim`: PASS (`187` files, `0` issues).
- `pnpm --filter @arcward/sim exec vitest run --project node src/digging/digging.test.ts`: **1/1 file, 19/19 tests PASS** (`1.095 s`).
  - `digging.tick idle`: `0.03 us/tick` (real budget `<= 10 us`).
  - `dig apply warm (r=2m)`: `0.20 ms` (real budget `<= 2.5 ms`).
