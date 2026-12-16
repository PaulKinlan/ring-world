# Sim transit state modular split (#7073, Refs #5374)

## Summary

Modularized `packages/sim/src/transit/state.ts` (`1,038` LOC — the largest remaining file in `packages/sim/src/`) into acyclic `<= 600` LOC submodules under `packages/sim/src/transit/state/`:

- `packages/sim/src/transit/state/runtime.ts` (`298` LOC): `TransitRuntime`, WeakMap `runtimes`, pre-allocated tick scratch buffers (`scratchPose`, `scratchScanResult`, `scratchStepTelemetry`), `transitEnabled`, `syncRingState`, and core helpers (`0` tick heap allocations).
- `packages/sim/src/transit/state/discovery.ts` (`209` LOC): `setTransitNetworkSource`, `discoverTransitStation`, `isTransitStationDiscovered`, `listDiscoveredStationIds`, `discoverNearbyStations`, `repairTransitSegment`, and `isTransitSegmentRepaired`.
- `packages/sim/src/transit/state/ride.ts` (`484` LOC): `startTransitRide`, `abortTransitRide`, and `stepTransit`.
- `packages/sim/src/transit/state/snapshot.ts` (`114` LOC): `peekTransitState`, `getTransitState`, `exportTransitSnapshot`, and `importTransitSnapshot`.
- `packages/sim/src/transit/state.ts` (`19` LOC): barrel re-exporting all 15 runtime functions cleanly.
- `packages/sim/src/transit/state-barrel.test.ts` (`81` LOC): verifies 15/15 exported functions, `<= 600` LOC cap, acyclic module DAG, and zero `performance.now()` calls.
- `tools/check/src/ratchets/god-files-allowlist.json`: removed `"packages/sim/src/transit/state.ts": 1038`.

## Verification and measurements

- `pnpm --filter @arcward/sim typecheck`: passed.
- Targeted `@arcward/sim` tests (`state-barrel`, `transit`, `relay`, `option-b`, `cylinder-light-sources`, `gear`, `ring-time-readers`): `7/7` files (`48/48` tests) passed, with `[sim-transit] dormantTick: 0.000078 ms/tick` (budget `0.005 ms`) and `activeRideTick: 0.004572 ms/tick` (budget `0.2 ms`).
- Stage-1 check (`--strict --browser=none`, `0` Chromium): recorded on the PR.
