# 2026-12-09 — `fix(sim/survival)` `lightAtInto` `absS` metres, teleport/fly/ring-switch fall-damage & `shelterPos` isolation (`#1514`)

- **Tool / model:** `[antigravity gemini-4-neon]` (`@water-border`)
- **Issue:** `#1514` (`found,bug,size-S`)
- **Branch:** `antigravity/fix-1514-sim-survival-light-teleport`

## What changed

Strictly inside `packages/sim/src/survival/`:

1. **`packages/sim/src/survival/system.ts`**:
   - **Fixed `lightAtInto` double-normalization bug:** Passes `absS(world.view.pos)` in metres (finite-guarded, with `u` clamped to `[-ring.widthM / 2, ring.widthM / 2]` and finite `timeS`) instead of `[0, 1)` `sNorm` to `lightAtInto(ring, absS, u, timeS, scratchLight)`, so shadow-square day/night chill tracks the explorer's actual position around the ring.
   - **Suppressed false fall-damage across teleports, fly mode, scripted paths & ring switches:** Tracks `lastRing` and `prevViewH` on `SurvivalRuntime`; detects `teleport()` jumps (`Math.abs(world.view.prev.h - activeRt.prevViewH) > 0.5`), `world.view.mode === 'fly'`, `world.path !== null`, and ring switches to force `landingSpeedMps = 0` and reset vertical pose tracking cleanly.
   - **Cleared cross-ring `shelterPos` on `setRing()`:** `syncRingState(rt, world)` clears `shelterPos` and resets fall tracking whenever `world.ring` changes (invoked from `tick`, `getSurvivalState`, `setSurvivalShelterPos`, `restAtShelter`, and `respawnAtShelter`) and validates finite coordinates in `setSurvivalShelterPos` and `isNearShelter`.
   - **Preserved signed `rawFootH` below datum (`h < 0`):** Keeps signed `rawFootH = rawViewH - EYE_HEIGHT_M` for descent-rate and `water.surfaceM >= rawFootH` freshwater checks while clamping `altitudeM = Math.max(0, rawFootH)` for lapse rate and `airDensityAt`.
2. **`packages/sim/src/survival/survival.test.ts`**:
   - Added regression test verifying:
     - sunlit vs eclipsed `absS` positions on a shadow-square ring differ by `> 8 °C` (`shadowNightDropC`) with no env override;
     - teleporting from `500 m` airborne to ground (`h = 1.75 m`) and descending in `fly` mode cause `0` fall damage;
     - switching rings via `setRing()` clears stale `shelterPos` (`restAtShelter` returns `false`);
     - crouch-drinking in a below-datum (`h = -8 m`, `surfaceM = -9 m`) freshwater river replenishes hydration.

## Checks

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `pnpm --filter @arcward/sim typecheck` & `lint`: **PASS** (`167` files, `0` issues)
- `pnpm --filter @arcward/sim exec vitest run src/survival/survival.test.ts`: **PASS** (`1/1` file, `6/6` tests, `0.00077 ms/tick` vs `0.2 ms` budget)
