# 2026-12-09 — `fix-1558-sim-transit-guards` (`sim/transit` view-mode teardown, zero-alloc pose sampling, and snapshot hardening)

**Tool / Model:** Antigravity (Gemini 4 Neon)  
**Issue:** #1558  
**Branch:** `antigravity/fix-1558-sim-transit-guards`

## What changed

1. **View-mode restoration on mid-ride teardown (`packages/sim/src/transit/state.ts`):** Added `restoreViewModeIfSaved()` and invoked it on `syncRingState()` (mid-ride `setRing` / `setRing(world, null)`), disabled/no-ring `stepTransit()` when `?flags=transit` is removed mid-ride, `abortTransitRide()` (even if the flag was just dropped), and error/arrival exits so the explorer is never left permanently stuck in `'fly'` mode.
2. **Zero-allocation ride pose sampling & `Infinity` guard (`packages/sim/src/transit/kinematics.ts`, `state.ts`):** Replaced the per-tick `{ ts0, s, u, h }` literal in `sampleCompressedRidePose()` with a module-level `scratchFromPos`, replaced `fromPos.ts0 || 0` / `fromPos.s || 0` with `Number.isFinite` checks (closing the `Infinity || 0` leak), added an optional `outDeriv` scratch parameter passed from `TransitRuntime.lastDeriv`, and reused `scratchPose` / `finishLook` on arrival.
3. **Hardened snapshot import & segment repair (`packages/sim/src/transit/state.ts`):** Guarded `snapshot.discoveredIds` and `snapshot.repairedSegments` with `Array.isArray`, added `parseCanonicalSegmentKey()` to reject malformed/self-loop/multi-pipe segment strings and canonicalize reversed pairs via `transitSegmentKey()`, and rejected `|` in `repairTransitSegment()`.
4. **Multi-hop frame-0 yaw consistency (`packages/sim/src/transit/state.ts`):** Aimed `initLook` in `startTransitRide()` at `firstTarget = stations[1] ?? toSt` to match hop-0 direction and tick-1 orientation.
5. **Regression tests (`packages/sim/src/transit/transit.test.ts`):** Verified view-mode restoration across mid-ride ring switches and flag removal, `Infinity` pose input safety + zero-alloc `outDeriv` reuse, malformed/reversed snapshot sanitization, `|` rejection in `repairTransitSegment`, and multi-hop frame-0 yaw alignment.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/sim typecheck`: PASS
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/sim lint`: PASS (`171` files, `0` issues)
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/sim exec vitest run src/transit/transit.test.ts`: PASS (`1/1` file, `10/10` tests; `dormantTick = 0.000126 ms/tick` vs `0.005 ms`, `activeRideTick = 0.003949 ms/tick` vs `0.20 ms`)
