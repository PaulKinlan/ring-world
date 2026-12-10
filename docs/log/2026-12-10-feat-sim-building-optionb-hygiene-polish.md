# 2026-12-10 — `sim/building`: Option B Glass-Bay Placement/Snapshot Enforcement, Defaulted Bands, Overflow-Safe Wrap & Hygiene Polish

- **Agent / Model:** `m2-craft` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-sim-building-optionb-hygiene-polish`
- **Refs:** `#1370`, `#2219`

## What changed

Strictly inside `packages/sim/src/building/**` (zero edits to `packages/core`, `packages/sim/src/index.ts`, `.wat`/`.wasm` binaries, or other packages):

1. **Pure `@arcward/core`-only Option B & overflow-safe leaf ([`packages/sim/src/building/option-b.ts`](../../packages/sim/src/building/option-b.ts)):**
   - Extracted zero-circular-import `BUILDING_OPTION_B_WINDOW_MARGIN = 0.04`, `resolveBuildingOptionBBandPairs` (even `6 -> 3`, odd `3 -> 3`, omitted/`NaN` `bands` on `ends: 'caps'` + `generator: 'oneill-banded-v1'` -> `3`, Option A `bands < 2` / open -> `0`), overflow-safe `wrapBuildingAbsS`, `wrapBuildingDeltaS`, `normaliseBuildingPosSafe`, and `isBuildingSiteOnOptionBWindow`.
2. **Placement, snapshot & throwing-ground enforcement ([`packages/sim/src/building/log.ts`](../../packages/sim/src/building/log.ts), [`packages/sim/src/building/system.ts`](../../packages/sim/src/building/system.ts)):**
   - Wired `isBuildingSiteOnOptionBWindow(ring, snapped)` into `RingBuildingLog.place(...)`, rejecting O'Neill Option B transparent glass-bay sites with `'out-of-bounds'` before querying `ground.heightAt` (keeping `BuildingRejectReason` 100% compatible with `apps/web`).
   - Hardened `RingBuildingLog.place(...)` & `approxTerrainSlopeRad(...)` via `safeGroundHeightAt` (`try/catch`) so throwing `Ground` providers never crash placement.
   - Upgraded `snapBuildingGridPos`, `importSnapshot`, and `replayBuildingOps` to use overflow-safe `normaliseBuildingPosSafe`, and added optional `ring` filtering to `RingBuildingLog.importSnapshot(...)` (passed from `importWorldBuildingSnapshot`) so Option B glass-bay parts/ops cannot be imported onto glass bays.
3. **Thermal enclosure & weathering hygiene ([`packages/sim/src/building/enclosure.ts`](../../packages/sim/src/building/enclosure.ts), [`packages/sim/src/building/index.ts`](../../packages/sim/src/building/index.ts), [`packages/sim/src/building/public.ts`](../../packages/sim/src/building/public.ts)):**
   - Re-exported the Option B helpers cleanly without circular imports.
   - Guarded `advanceBuildingWeathering` with `Object.hasOwn` on `BUILDING_WEATHER_WEAR_PER_HOUR` and `BUILDING_PART_WEAR_FACTOR` so prototype keys (`'toString'`, `'constructor'`, `'__proto__'`) never produce `NaN` patina.
   - Hardened `evaluateShelterEnclosureInto` and `repairBuildingWeathering` against non-finite `probePos`/`centerPos`/`windIntensity` and used overflow-safe `wrapBuildingDeltaS`.
4. **Regression tests ([`packages/sim/src/building/enclosure.test.ts`](../../packages/sim/src/building/enclosure.test.ts)):**
   - Added end-to-end coverage for defaulted Option B bands, glass-bay placement rejection with `0` ground calls, Option B snapshot filtering, prototype-key weathering rejection, non-finite probe/repair guards, throwing `Ground` isolation, and huge safe-integer `ts0` wrap precision.

## Verification & measurements

- `./node_modules/.bin/biome check packages/sim/src/building/`: **14 files, 0 issues**.
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**.
- `./node_modules/.bin/vitest run --root packages/sim --project node src/building/`: **3/3 files, 15/15 PASS** (`evaluateShelterEnclosureInto = 0.869 us/call` vs `50 us` budget; `tick(64 parts) = 0.00003 ms/call` vs `0.2 ms` budget; WASM `evaluateShelter(512 parts) = 0.1161 ms vs TS 0.8821 ms (7.60x raw)`).
- `./node_modules/.bin/vitest run --root apps/web --project node src/building/`: **3/3 files, 19/19 PASS**.
- `node tools/check/src/cli.ts`: **17/17 PASS**.
