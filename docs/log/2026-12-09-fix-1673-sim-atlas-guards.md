# 2026-12-09 — `fix-1673-sim-atlas-guards` (`sim/atlas` degenerate ring geometry, ring-detach teardown & `MAX_SAFE_INTEGER` waypoint ID guards)

**Tool / Model:** Antigravity (Gemini 4 Neon)  
**Issue:** #1673  
**Branch:** `antigravity/fix-1673-sim-atlas-guards`

## What changed

1. **Degenerate `RingSpec` geometry guards (`packages/sim/src/atlas/state.ts`):** Guarded `activeAtlas()` and `stepAtlas()` against non-finite/non-positive `sectorSizeM(ring)`, `ring.circumferenceM`, and `ring.widthM` so degenerate rings never produce `NaN` sector indices or call `visitSector(NaN, NaN)`.
2. **Ring-detach & flag-disable teardown (`packages/sim/src/atlas/state.ts`):** Added `clearAtlasCache(rt, clearRing)` called when `world.ring === null` (in both `stepAtlas` and `getWorldAtlas`) and when `?flags=sim-atlas` is disabled (`stepAtlas`), ensuring re-attaching the same `RingSpec` reference after `setRing(world, null)` starts with a fresh atlas and zero stale `cellFeatures` (keeping dormant worlds strictly 0-alloc via `runtimes.get(world)`).
3. **`RingAtlas.loadSnapshot()` & waypoint ID safety (`packages/sim/src/atlas/atlas.ts`):** Rejected non-object/`undefined` snapshots without throwing `TypeError` and rejected `wp.id >= Number.MAX_SAFE_INTEGER` (preventing `#waypointIds.next` float overflow and colliding future waypoint IDs).
4. **Regression tests (`packages/sim/src/atlas/atlas.test.ts`):** Verified non-object snapshot rejection, `MAX_SAFE_INTEGER` waypoint ID filtering + safe next-ID increment, `spec -> null -> spec` clean atlas reset, and degenerate ring geometry safety.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/sim typecheck`: PASS
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/sim lint`: PASS (`187` files, `0` issues)
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/sim exec vitest run src/atlas/atlas.test.ts`: PASS (`1/1` file, `15/15` tests; `sim-atlas tick = 0.0204 ms/tick` vs `0.1 ms` budget)
