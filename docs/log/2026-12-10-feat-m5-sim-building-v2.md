# M5 Modular Shelter Thermal Enclosure, Stability & Weathering Sim v2 (`packages/sim/src/building/**`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-m5-sim-building-v2`
- **Refs:** `#1370`, `#331`, `#2219` (M5 Building Sim v2 `#4710`)

## What Changed
1. **Zero-Alloc Deterministic Shelter Thermal Enclosure & Windbreak Solver (`packages/sim/src/building/enclosure.ts`):**
   - Added `createShelterEnclosureSample()` + `evaluateShelterEnclosureInto(parts, ring, probePos, opts, out)` sweeping the SoA `BuildingPartInstanceBuffer` directly (wrap-safe circumferential `deltaS`, zero hot-path allocations) to compute `enclosureFactor`, `windChillAttenuation`, `hearthWarmth`, `stabilityFactor`, cardinal wall quadrant mask (`0..4`), roof/beacon/strut counts, and `meanPatina`.
2. **O'Neill Option B Glass-Strip Foundation Guard & Variable-Gravity Load (`enclosure.ts`):**
   - Added `resolveBuildingOptionBBandPairs` (normalizing even `bands: 6` & odd `bands: 3` -> `3L+3W`, `0` on open rings & Option A cylinders), `isBuildingSiteOnOptionBWindow`, and `evaluateBuildingSiteSafety` enforcing glass-strip foundation exclusion and `0.2g..2.5g` structural span/reinforcement scaling (`alloy-strut` relief above `1.35g`).
3. **Deterministic Weathering & Salvage Repair State (`enclosure.ts`, `index.ts`, `public.ts`):**
   - Added `advanceBuildingWeathering(world, exposure, dtHours)` across `calm | rain | storm | frost | salt-spray` with per-material resistance and enclosure shielding, mirrored directly into `BuildingPartInstanceBuffer.patina` (pairing with `@bank-lip`'s `#3290` weathered building shader).
   - Added `repairBuildingWeathering(world, centerPos?, radiusM?, repairAmount?)` resetting patina cleanly and emitting transition-only `obs.event('building.weathering.repaired', ...)`.

## Verification
- `node tools/check/src/cli.ts`: **PASS (17/17 incl. `determinism`, `layers`, `exports`, `pr-quality-guards`)**
- `biome check packages/sim/src/building/`: **PASS (`13` files, `0` issues)**
- `tsc -p packages/sim/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/sim` Node Vitest (`src/building/` incl. WASM kernel): **PASS (`3/3` files, `14/14` tests, `637 ms`)**
  - `evaluateShelterEnclosureInto`: **`0.348 us/call`** (`factor = 1.00`, budget `< 50 us` real / `< 500 us` 10x CI cap)
  - `sim-building tick(64 parts)`: **`0.00003 ms/call`**, WASM `evaluateShelter(512 parts)`: **`0.1101 ms`** (`8.86x` speedup)
