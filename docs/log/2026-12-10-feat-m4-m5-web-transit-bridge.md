# M4/M5 Web Transit Relay Bridge, Option B Disembarkation Safety & Live Timetable (`apps/web/src/transit/**`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-m4-m5-web-transit-bridge`
- **Refs:** `#1355`, `#1303`, `#331`, `#2219` (M4/M5 Web Transit App Bridge `#4669`)

## What Changed
1. **M5 Repairable Transit Relay Bridge (`apps/web/src/transit/relay-bridge.ts`, `boot.ts`):**
   - Added `TRANSIT_RELAY_REPAIRED_EVENT = 'arcward:transit-relay-repaired'` listener + additive `TransitBootHandle.restoreRelay(stationId?, stage?)` and `getRelayStage(stationId)` hooks pairing with `?flags=survival` (`#3299`) and `@arcward/sim` transit relays (`#3317`) with zero edits to `@arcward/core` or `apps/web/src/flags/transit.ts`.
   - Advances hub relays monotonically (`damaged -> salvaged -> online`), supports explicit `stationId` or `worldPos` proximity match (`2 km` default), auto-unlocks fast-travel discovery on `'online'`, boosts corridor speed (`1.0x / 1.18x / 1.45x`, scenic floor `>= 5.5 s`) & service frequency (`1.0x / 1.35x / 2.0x`), and clears cleanly on `onRingChange` & `stop()`.
2. **O'Neill Option B Banded-Cylinder Glass-Strip Disembarkation Safety (`relay-bridge.ts`, `boot.ts`):**
   - Added `resolveWebTransitOptionBBandPairs` (normalizing even `6` & odd `3` bands -> `3L+3W`), `isWebTransitPosOnOptionBWindow`, and zero-alloc `snapTransitArrivalToSafeLandStrip` wired into `completeRide` so arriving on an O'Neill Option B cylinder never drops players onto transparent window strips (`phase = 0.25`).
3. **Zero-Allocation Live Corridor Timetable & Boarding Telemetry (`relay-bridge.ts`, `boot.ts`):**
   - Added zero-allocation `createWebTransitTimetableSample()` + `sampleWebTransitTimetableInto` and `TransitBootHandle.getTimetable()` covering `tube` (`90 s`) vs `rim-wall` (`180 s`, `lineId >= 10`) cadence, relay frequency speedup, and all 5 live boarding phases (`approaching | alighting | boarding | departing | in-transit`) + `doorsOpen`.

## Verification
- `node tools/check/src/cli.ts`: **PASS (17/17 incl. `pr-quality-guards`)**
- `biome check apps/web/src/transit/`: **PASS (`8` files, `0` issues)**
- `tsc -p apps/web/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/web` Node Vitest (`src/transit/`): **PASS (`3/3` files, `15/15` tests, `1.17 s`)**
  - `sampleWebTransitTimetableInto`: **`0.154 us/call`** (`factor = 1.00`, budget `< 50 us` real / `< 500 us` 10x CI cap)
  - `transit-boot-poll`: **`0.0185 ms/poll`** (`factor = 1.00`, budget `< 0.15 ms` real / `< 1.5 ms` CI cap)
