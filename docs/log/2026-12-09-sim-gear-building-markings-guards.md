# Session log: harden `sim/{gear,building,markings}` guards & serialization (`2026-12-09`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/fix-sim-gear-building-markings-guards`
- **Issue / Refs:** `Refs #172, #1370, #1422, #1522, #1539, #1700, #1714, #1726`

## Audit Findings & Fixes

1. **`packages/sim/src/gear/` (`catalog.ts`, `system.ts`, `gear.test.ts`):**
   - Deep-froze `SURVEY_LENS_CATALOG` and `SUIT_GEAR_CATALOG` entries (including nested `costs` arrays and cost records) inside `LENS_BY_ID` / `SUIT_BY_TIER`, and null/non-finite-guarded `computeGearSurveyRangeM(spec, lensId)`.
   - Separated `hudDetail.beacons` from `rt.beacons` with cloned records in `syncDerivedState(..., true)` so mutating `getGearHudDetail(world).beacons` cannot corrupt live runtime beacons or `exportGearSnapshot` while preserving preallocated container references.
   - Synced `hudDetail.active = true` / `hudDetail.visible = true` when re-enabled via `world.flags` in `gearSystem.tick`, matching the disable path.
   - Added `lastRing: RingSpec | null` tracking to `GearRuntime` so `syncRingReset` clears beacons and relay repairs when switching to a twin `RingSpec` sharing the same `ringClass:seed` or across `null` detach/reattach.
   - Hardened `deployShelterBeacon` and `importGearSnapshot` against `Array.isArray` snapshots, degenerate `world.ring` specs (`widthM <= 0`, `radiusM <= 0`, `circumferenceM <= 0`), out-of-band `|u| > widthM * 0.5`, extreme `radiusM` (`[1, 256]`) and negative `deployedAtTimeS`, untrimmed `activeBeaconId`, multi-pipe / overlong `repairedTransitSegments`, and unbounded array scans.

2. **`packages/sim/src/building/` (`catalog.ts`, `log.ts`, `system.ts`, `building.test.ts`):**
   - Froze `BUILDING_PART_SPECS` and each spec entry, and guarded `getBuildingPartSpec(kind)` with `isValidBuildingPartKind(kind)` (throwing `RangeError` instead of returning `Object`/`Object.prototype` for `'__proto__'`, `'constructor'`, or `'toString'`).
   - Added `MAX_SAFE_RING_COORD` (`1e15`) bounds to `isPosFinite`, normalized `{0,0,0,0}` fallback in `snapBuildingGridPos` on non-finite/overflowing inputs, `null`-guarded `place()` `req` and degenerate `ring.radiusM <= 0` / non-positive `maxParts`, and skipped malformed/prototype-kind parts cleanly in `evaluateEnclosedShelterInto`.
   - Made `RingBuildingLog.importSnapshot(raw, circumferenceM, maxAbsUM?)` atomic (builds `imported[]` before mutating `this.parts`), rejected `Array.isArray`, bounded scan iterations (`MAX_IMPORT_PART_SCAN = 2048`), validated `maxAbsUM`, and wired `world.ring.widthM * 0.5` + `radiusM > 0` checks in `importWorldBuildingSnapshot`.

3. **`packages/sim/src/markings/` (`catalog.ts`, `log.ts`, `state.ts`, `surface.ts`, `markings.test.ts`):**
   - Froze `stampMeta` / `pigmentSpec` catalog records (including RGB tuples) and guarded `stampMeta` / `pigmentSpec` lookups against unknown/prototype keys (`RangeError`).
   - Added `MAX_SAFE_RING_COORD` (`1e15`) checks across `isFinitePos`, `setWorldMarkingSpawnAnchor` (also normalizing anchor via `normalisePos`), `sampleMarkingSurface` (plus `ctx?.spec`, `view?.pos`, and `ctx.spec.radiusM > 0`), and safe fallback `'0:0'` in `markingCellKey`.
   - Hardened `validateMarkingPlacement`, `applyStamp`, `eraseWorldMarking`, `importSnapshot`, `importWorldMarkingSnapshot`, and `replayMarkingOps` against `null`/array inputs, whitespace-only `id`s, degenerate `radiusM <= 0`, and out-of-bounds `op.pos.u`.

## Verification (`packages/sim`)

- `pnpm exec biome check --write packages/sim/src/gear packages/sim/src/building packages/sim/src/markings`: **PASS** (`Checked 18 files in 17ms. No fixes applied.`, `0` warnings).
- `pnpm --filter @arcward/sim exec tsc --noEmit`: **PASS**.
- `pnpm --filter @arcward/sim exec vitest run`: **PASS** — **`46 passed | 1 skipped (47)`** files (`381 passed | 1 skipped (382)` tests in `12.40s`; `1` pre-existing skipped test in `src/water/capture.test.ts`):
  - `src/gear/gear.test.ts`: **`8/8`** (`365 ms`, `[sim-gear] tick(active suit) normalised=0.00016 ms/call`).
  - `src/markings/markings.test.ts`: **`7/7`** (`519 ms`, `[world-markings] idle=0.028 us/tick, active(256)=0.029 us/tick`).
  - `src/building/building.test.ts`: **`7/7`** (`176 ms`, `[sim-building] tick(64 parts) normalised=0.00005 ms/call`).
- `pnpm exec turbo run typecheck lint --affected`: **PASS** (`14/14` tasks).
- `pnpm --filter @arcward/web run build`: **PASS** (`625 ms`).
- `node tools/check/src/cli.ts`: **PASS**.
