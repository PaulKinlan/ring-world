# 2026-12-09 — Fix `sim/building` Cross-Ring Reset, Multi-Shelter Evaluation, Snapshot Bounds, and Tile-Local Snapping (`#1522`)

**Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)  
**Issue:** `#1522` (`bug(sim/building): clear parts on ring switch, evaluate all beacon/roof shelter anchors, clamp imported scales & deduplicate IDs, and snap tile-locally`)  
**Branch:** `antigravity/fix-1522-sim-building-ring-reset`

## Root Causes

Auditing `packages/sim/src/building/{system.ts,log.ts}` found four deterministic simulation bugs:

1. **Cross-ring building & shelter leak on ring switch:** Switching `world.ring` updated `ringKey` and set `dirty = true` without clearing `rt.log.parts`, `rt.parts.count`, `rt.log.nextId`, or `rt.state.enclosedShelter`, causing Ring A's buildings and active shelter center to leak onto Ring B. Mutation/snapshot helpers (`placeWorldBuildingPart`, `removeWorldBuildingPart`, `exportWorldBuildingSnapshot`, `importWorldBuildingSnapshot`) also bypassed ring-switch reconciliation.
2. **Multi-beacon / multi-shelter false negative:** `evaluateEnclosedShelterInto()` broke on the first `shelter-beacon` (or `roof-slate`) in `parts[]`, so placing an open waypoint beacon before building an enclosed 3-wall + roof + beacon cabin elsewhere caused `enclosedShelter.sheltered` to remain `false` permanently.
3. **Unclamped `scaleX/Y/Z` & duplicate IDs in `importSnapshot()`:** Unlike `place()` (which clamps scales to `[0.25, 4]`), `importSnapshot()` accepted arbitrary positive scale factors and duplicate part IDs.
4. **Great Ring `snapBuildingGridPos()` precision path:** Converting through `absS()`/`fromAbsS()` unnecessarily left tile-local coordinates when `TILE_BASE_M = 64` is an exact multiple of `BUILDING_GRID_M = 2`.

## Changes

- `packages/sim/src/building/log.ts`:
  - Snaps `norm.s` tile-locally in `snapBuildingGridPos()` when `safeC >= TILE_BASE_M && TILE_BASE_M % BUILDING_GRID_M === 0 && safeC % TILE_BASE_M === 0`, preserving exact `ts0` on `15_000_000_000`-tile Great Rings across the `ts0 = 0` wrap seam.
  - Updates `evaluateEnclosedShelterInto()` to inspect all `shelter-beacon` anchors first and then `roof-slate` anchors zero-allocation, returning the first enclosed shelter and marking only parts within that shelter `enclosed = true`.
  - Adds `RingBuildingLog.clear()` and hardens `importSnapshot()` to clamp `scaleX/Y/Z` to `[0.25, 4]` and deduplicate imported part IDs while preserving `nextId > maxId`.
- `packages/sim/src/building/system.ts`:
  - Adds `syncRing(world, rt)` called across `getBuildingState`, `placeWorldBuildingPart`, `removeWorldBuildingPart`, `exportWorldBuildingSnapshot`, `importWorldBuildingSnapshot`, and `system.tick` so switching or clearing `world.ring` cleanly resets the log, SoA count, patina tick, and `enclosedShelter`.
- `packages/sim/src/building/building.test.ts`:
  - Adds unit tests for open-beacon + distant-enclosed-cabin multi-anchor detection, cross-ring clear on `setRing(w, ringB, ...)`, `importSnapshot()` scale clamping & duplicate-ID dedup, and `15_000_000_000`-tile Great Ring seam snapping.

## Verification

- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`).
- `pnpm --filter @arcward/sim typecheck` — PASS.
- `pnpm --filter @arcward/sim exec biome check .` — PASS (`167` files, `0` issues).
- `pnpm --filter @arcward/sim exec vitest run src/building/` — PASS (**1/1 file, 5/5 tests**, `72 ms`; `tick(64 parts) normalised = 0.00003 ms/call` vs `0.20 ms` budget).
