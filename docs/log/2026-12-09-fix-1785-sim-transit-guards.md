# 2026-12-09 — Fix sim/transit non-finite coords, degenerate ring switches, gravityG/duration overflow & ID validation (#1785)

**Tool / model:** Antigravity (`gemini-4-neon`), worker `@water-border`
**Issue:** #1785
**Branch:** `antigravity/fix-1785-sim-transit-guards`

## What changed
- `packages/sim/src/transit/state.ts`:
  - Guarded `isFiniteRingPos(world.view.pos)` in `discoverNearbyStations()` and `stepTransit()` idle rescan so non-finite coordinates never reach `stationsNear()` or permanently poison `scanAnchorPos`.
  - Synced/aborted existing rides when switching onto a degenerate ring (`!Number.isFinite(C) || C <= 0`) inside `stepTransit()` so `savedViewMode` is restored instead of stuck in `'riding'`/`'fly'`.
  - Updated `posMovedExternally()` to return `true` when coordinates or deltas are non-finite so corrupt `NaN` view positions abort active rides cleanly.
  - Validated `isFiniteRingPos(st.surfacePos) && isFiniteRingPos(st.vaultPos)` across route stations and `Number.isFinite(cum) && cum > 0` for summed hop durations before mutating state in `startTransitRide()`.
  - Sanitized `ring.gravityG`, `route.distanceM`, `hop.distanceM`, and `effG` across `resetRideTelemetry`, `startTransitRide`, and `stepTransit` so non-finite gravity or distances cannot poison `minEffectiveG` or `traveledM`.
  - Added `isValidStationId()` (`typeof === 'string' && id.trim().length > 0`) across `discoverTransitStation()`, `repairTransitSegment()`, `isTransitSegmentRepaired()`, `startTransitRide()`, `parseCanonicalSegmentKey()`, and `importTransitSnapshot()`.
- `packages/sim/src/transit/transit.test.ts`:
  - Added regression coverage for all 5 paths (`#1785`).

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/sim typecheck`: PASS (`tsc --noEmit`)
- `pnpm --filter @arcward/sim lint`: PASS (`biome check .`, `191` files, `0` issues)
- `pnpm --filter @arcward/sim exec vitest run src/transit/transit.test.ts`: PASS (`11/11` tests, `833 ms`; `dormantTick = 0.000075 ms/tick`, `activeRideTick = 0.003856 ms/tick` vs `< 0.2 ms` budget)
