# 2026-12-10 — Sim Transit Option B Defaulted 3L+3W, Safe Land-Strip Embark/Disembark & Zero-Leak Ride Lifecycle (`packages/sim/src/transit/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-transit-optionb-lifecycle-polish`
- **Scope (`5` files):** `packages/sim/src/transit/{option-b.ts,relay.ts,state.ts,relay.test.ts}` + this log. Strictly disjoint from `packages/core`, `packages/sim/src/index.ts`, `packages/sim/src/water/`, `packages/sim/src/thermals/`, `packages/sim/src/player/`, `apps/web/`, `.wat`/`.wasm` binaries, and `pnpm-lock.yaml`.

## What Changed

1. **Pure leaf `option-b.ts` with defaulted `oneill-banded-v1` `3L+3W` & overflow-safe multi-tile wrap (`option-b.ts`, `relay.ts`):**
   - Extracted zero-alloc Option B helpers (`resolveTransitOptionBBandPairs`, `isTransitPosOnOptionBWindow`, `snapTransitStopToLandStripInto`) into a pure leaf module `packages/sim/src/transit/option-b.ts` (re-exported identically from `relay.ts` with zero circular imports).
   - Normalized omitted / `null` / non-finite `bands` on `ends === 'caps'` + `generator === 'oneill-banded-v1'` to `3` pairs (`3L+3W`), while keeping explicit `bands: 1` Option A and open rings at `0`.
   - Added `isFiniteRingPos` and pre-wrapped `ts0` modulo `C / TILE_BASE_M` so extreme `ts0` or `NaN` positions never overflow `absS(pos)`.
2. **Safe Option B Land-Strip embark & disembark snapping (`state.ts`):**
   - Wired zero-alloc `snapTransitStopToLandStripInto` on BOTH ride embark (`startTransitRide`) and arrival disembark (`stepTransit`), guaranteeing transit passengers never embark or alight onto recessed `-8 m` Option B transparent glass skylight bays (leaving open rings, Option A cylinders, and safe Land Strip stops untouched).
3. **Zero dynamic FOV, stale player velocity, or invalid-ring `'fly'` mode leaks (`state.ts`):**
   - Added `resetTransitFovIfNeeded` (when `?flags=traversal-feel` is active) and `clearPlayerVelocityOnTransitExit` across embark, ride completion, manual abort, path/teleport yield, flag disable, and ring swaps.
   - Fixed the invalid-ring guard (`!Number.isFinite(C) || C <= 0`) in `stepTransit` so active rides cleanly restore `savedViewMode`, reset FOV/velocity, and clear ride telemetry even when `existing.lastRing === ring`.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/sim/src/transit/`: **15 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit`: **0 errors**
- `@arcward/sim` Node Vitest (`src/transit/`): **3/3 files, 20/20 PASS (`6.20 s`)**
  - `transit/wasm/wasm.test.ts`: **4/4 PASS** (`sampleTrajectory(512) = 0.0580 ms (4.54x)`, `discoverNearbyStations(512) = 0.0746 ms (2.49x)`, bit-exact TS/WASM parity)
  - `transit/relay.test.ts`: **4/4 PASS** (`sampleCorridorTimetableInto = 0.041 us/call`, real budget `50 us`)
  - `transit/transit.test.ts`: **12/12 PASS** (`activeRideTick = 0.000552 ms/tick`, `dormantTick = 0.000041 ms/tick`)
