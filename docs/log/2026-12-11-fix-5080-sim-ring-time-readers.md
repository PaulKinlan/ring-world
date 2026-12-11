# 2026-12-11 — Switch counting sim readers to ring time & re-anchor saved timestamps (`Closes #5080`)

- **Agent:** Antigravity (`render-taa`)
- **Branch:** `antigravity/fix-5080-sim-ring-time-readers`
- **Issue:** `#5080`
- **Design:** `docs/design/61-ring-time.md`
- **Decision (proposed):** `docs/decisions/2026-12-11-ring-time-saved-timestamps.md`

## What Changed

1. **Switched all 10 counting sim readers from `world.clock.timeS` to `ringNowS(world.clock)`:**
   - `packages/sim/src/ecology/state.ts` (lines 175, 447, 645): ecology step progression follows ring time (`1000×` previews no longer fast-forward herds), and tracks `lastClockMode` so switching `free <-> real` re-anchors cleanly with zero bogus catch-up steps.
   - `packages/sim/src/journal/state.ts`: `recordWorldJournalEntry` & `recordWorldProvinceVisit`.
   - `packages/sim/src/markings/state.ts`: `stampWorldMarking`, `eraseWorldMarking`, `queryNearbyWorldMarkings`.
   - `packages/sim/src/cairns/state.ts`: `placeWorldCairn`, `removeWorldCairn`, `rechargeWorldCairn`, `queryVisibleWorldCairns`, `stepCairns`.
   - `packages/sim/src/echo-stones/state.ts`: `placeWorldEchoStone`, `removeWorldEchoStone`, `queryNearbyWorldEchoStones`.
   - `packages/sim/src/artifacts/state.ts`: `placeWorldBottle`, `placeWorldChime`, `removeWorldArtifact`, `queryVisibleWorldArtifacts`.
   - `packages/sim/src/gear/system.ts`: `deployShelterBeacon` (`deployedAtTimeS`).
   - `packages/sim/src/transit/relay.ts`: `advanceTransitRelay` (`repairedAtS`) and `sampleCorridorTimetableInto` (corridor timetable phase). Left `packages/sim/src/transit/state.ts:910` (shadow flicker) on `world.clock.timeS` per `#5080`.
   - `packages/sim/src/survival/system.ts`: `lightAtInto` warmth lookup uses `ringNowS(world.clock)` so pausing at noon during real night does not keep the explorer warm.
   - `packages/sim/src/agent-api/{types.ts,observe.ts}`: added `readonly ringTimeS: number` alongside `readonly simTimeS: number` on `AgentSurroundings` and populated both in both return paths (`simTimeS` = time on show, `ringTimeS` = authoritative ring time; identical in `free` mode).
   - Intentionally left display/preview readers untouched on `world.clock.timeS`: `fauna/state.ts`, `transit/state.ts` shadow flicker, `system-space/*`, `survey/system.ts`, `core/world.ts`, `replay/*`, `worker.ts` view snapshot, `weather-terminator/state.ts`, `thermals/system.ts`.

2. **Cross-epoch saved-timestamp bridge (`free <-> real`):**
   - Created `packages/sim/src/clock/timestamp-bridge.ts` (`RING_REAL_TIME_STAMP_THRESHOLD_S = 10_000_000`, `computeSimTimestampShiftS`, `shiftSimTimestamp`) and proposed decision record `docs/decisions/2026-12-11-ring-time-saved-timestamps.md`.
   - Wired `reanchorTimestamps(clock)` on snapshot import across all 7 persistent stores (`journal`, `markings`, `cairns`, `echo-stones`, `artifacts`, `gear`, `transit/relay`).
   - Same-epoch loads (`free -> free`, `real -> real`) apply `shiftS === 0` (zero mutation). Cross-epoch loads (`free -> real` and `real -> free`) anchor the newest stamp to `ringNowS(clock)` while preserving relative chronological gaps, record monotonicity (`createdSimS <= lastVisitedSimS` / `lastSimS`), `#drifting` bottle map references, `damaged` relay `0` sentinels, dirty persistence flags, and spatial cache invalidation (`#spatialDirty`, `#visDirty`, `#chimeDirty`).

3. **Docs & Tests:**
   - Updated `docs/design/61-ring-time.md` "As built" bullets to reflect `#5080`.
   - Added `packages/sim/src/clock/ring-time-readers.test.ts` covering all 10 readers, `free <-> real` bidirectional cross-epoch re-anchoring across all 7 persistent stores, ecology mode-switch re-anchoring, survival paused-noon-during-night warmth check, and `observeSurroundings` reporting both `simTimeS` and `ringTimeS`.

## Verification

- `pnpm --filter @arcward/sim exec vitest run --repeats 4 src/clock/ring-time-readers.test.ts`: PASS (`7/7` × `5` repeats = `35/35`).
- `pnpm --filter @arcward/sim exec vitest run src/clock/ src/ecology/ src/journal/ src/markings/ src/cairns/ src/echo-stones/ src/artifacts/ src/gear/ src/transit/ src/survival/ src/agent-api/`: PASS (`22/22` files, `158/158` tests).
- Off-GPU `pnpm check --browser=none --no-shared-browser` run on latest commit (recorded below / in PR comment).
- Final uncached Chromium `pnpm check` queued in `[chromium-slot]` alongside `PR #5105`.
