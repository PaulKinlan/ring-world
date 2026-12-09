# 2026-12-09 — `fix-1539-sim-gear-guards` (`sim/gear` pressurization teardown, beacon validation, snapshot hardening & respawn reset)

**Tool / Model:** Antigravity (Gemini 4 Neon)  
**Issue:** #1539  
**Branch:** `antigravity/fix-1539-sim-gear-guards`

## What changed

1. **Pressurization lifecycle teardown (`packages/sim/src/gear/system.ts`):** Tracked `appliedPressurized` on `GearRuntime` and cleared `survival.pressurized = false` whenever the explorer unequips a pressurized suit (`setEquippedSuitGear` / `unlockAndEquipSuitGear`), disables `sim-gear` (`setGearEnabled`), imports an unpressurized snapshot, switches rings, or enters `needsRespawn`, without clobbering external `survival.pressurized` overrides.
2. **Beacon coordinate validation before item consumption (`packages/sim/src/gear/system.ts`):** Validated `isFiniteRingPos(rawPos)` in `deployShelterBeacon()` prior to removing `'shelter-beacon'` from the pack (returning `{ ok: false, reason: 'invalid-target' }`).
3. **Hardened `importGearSnapshot()` (`packages/sim/src/gear/system.ts`):** Added `Array.isArray` guards across all imported lists, filtered non-finite / duplicate-ID / invalid beacons, normalized beacon coordinates to `world.ring.circumferenceM`, validated `activeBeaconId` against retained beacons, synced or cleared `setSurvivalShelterPos(world, null)` on missing/cross-ring beacons, validated canonical `from|to` transit segments, sanitized `repairedLightMask` and `nextBeaconSeq`, and reset `hasPrevAir`/`hasPrevWarmth`.
4. **Ring-switch & respawn consistency (`packages/sim/src/gear/system.ts`):** Added `syncRingReset(world, rt)` to lens/suit mutations and cleared `hasPrevAir`/`hasPrevWarmth` while `survival.needsRespawn` is `true`.
5. **Regression tests (`packages/sim/src/gear/gear.test.ts`):** Verified `survival.pressurized` clears on unequip and disable (resuming hypoxia drain in thin air), non-finite beacon coordinates preserve `'shelter-beacon'`, and malformed/partial/duplicate snapshots sanitize cleanly and clear dangling shelter state.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/sim typecheck`: PASS
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/sim lint`: PASS (`167` files, `0` issues)
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/sim exec vitest run src/gear/gear.test.ts`: PASS (`1/1` file, `6/6` tests; `0.00013 ms/tick` vs `0.15 ms` budget)
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/sim exec vitest run --project node`: PASS (`37/37` passed, `1` skipped, `309/309` tests, `8.71 s`)
