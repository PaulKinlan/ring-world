# M4/M5 Transit Network & Repairable Relay Sim v2 (`packages/sim/src/transit/**`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-m4-m5-sim-transit-v2`
- **Refs:** `#1303`, `#331`, `#2219` (M4/M5 Transit Network assignment `#4603`)

## What Changed
1. **M5 Repairable Transit Relay Progression (`packages/sim/src/transit/relay.ts`):**
   - Added per-world `WeakMap`-backed hub relay progression (`damaged -> salvaged -> online`, pairing with `repairable-transit-hub`) with deterministic speed (`1.0x -> 1.18x -> 1.45x`) and service-frequency (`1.0x -> 1.35x -> 2.0x`) boosts (`getTransitRelayState`, `advanceTransitRelay`, `computeCorridorRelayBoost`, `exportTransitRelaySnapshot`, `importTransitRelaySnapshot`).
   - Bringing a hub `'online'` automatically unlocks it in the transit discovery set via `discoverTransitStation(..., 'manual')`, and ring swaps clear stale hub state cleanly.
2. **O'Neill Option B Banded-Cylinder Glass-Strip Stop Safety (`relay.ts`):**
   - Added `resolveTransitOptionBBandPairs` (normalizing even `6` & odd `3` bands -> `3L+3W`), `isTransitPosOnOptionBWindow`, and zero-allocation `snapTransitStopToLandStripInto` keeping rim/tube stops strictly on habitable Land Strips (`phase = 0.25`).
3. **M4 Live Multi-Hop Corridor Timetable & Boarding/Alighting Kinematics (`relay.ts`, `index.ts`, `public.ts`):**
   - Added zero-allocation `createTransitTimetableSample()` + `sampleCorridorTimetableInto(world, station, lineClass, out)` modeling deterministic `tube` (`90 s`) vs `rim-wall` (`180 s`) headways, relay frequency speedup, and all 5 live platform phases (`approaching -> alighting -> boarding -> departing -> in-transit`) with door state.
   - Added `estimateMultiHopCorridorEta(world, route, originStation?)` combining per-hop relay speed boosts and platform wait ETA.

## Verification
- `node tools/check/src/cli.ts`: **PASS (17/17 incl. `determinism`, `pr-quality-guards`)**
- `biome check packages/sim/src/transit/`: **PASS (`14` files, `0` issues)**
- `tsc -p packages/sim/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/sim` Node Vitest (`src/transit/` incl. WASM kernel): **PASS (`3/3` files, `19/19` tests, `1.10 s`)**
  - `sampleCorridorTimetableInto`: **`0.137 us/call`** (`factor = 1.00`, budget `< 50 us` real / `< 500 us` 10x CI cap)
  - `activeRideTick`: **`0.003160 ms/tick`**, `dormantTick`: **`0.000121 ms/tick`**
