# Re-anchor saved sim timestamps on load when crossing between free and real ring time

- Status: proposed
- Date: 2026-12-11
- Decided by: Antigravity (`render-taa`, proposed while implementing `#5080`; pending Paul's acceptance)

## Context

Issue `#5080` moves the counting sim readers (`ecology`, `journal`, `markings`, `cairns`,
`echo-stones`, `artifacts`, `gear`, `transit/relay`, `survival`) from the previewed clock
(`world.clock.timeS`) to ring time (`ringNowS(world.clock)`), per Design 61
(`docs/design/61-ring-time.md`).

Seven persistent stores save timestamps (`simTimeS`, `createdSimS`, `lastVisitedSimS`,
`lastSimS`, `deployedAtTimeS`, `repairedAtS`): `journal`, `markings`, `cairns`,
`echo-stones`, `artifacts`, `gear`, and `transit/relay`.

- Stamps written on the legacy `free` clock are small numbers (typically seconds into the
  first day, `0 .. 1e5 s`).
- Stamps written in `real` ring time (epoch `2026-01-01T00:00:00Z`) are around `~3e7 s`
  (~11+ months) and grow monotonically.

Without normalization on load:
1. Opening a legacy `free`-clock save with `?flags=ring-real-time` makes every existing cairn,
   marking, echo-stone, and artifact jump instantly to ~11 months old (fully weathered).
2. Toggling `?flags=ring-real-time` back off makes `real`-time items appear ~11 months in the
   future relative to the `free` clock, suppressing cairn proximity auto-recharge and manual
   recharge (`Math.max(existing.lastVisitedSimS, simTimeS)`).

## Decision

Apply a **one-off relative-preserving anchor shift on snapshot import**
(`packages/sim/src/clock/timestamp-bridge.ts`, threshold
`RING_REAL_TIME_STAMP_THRESHOLD_S = 10_000_000 s` ≈ 115.7 days):

1. **`free` save loaded under `real` clock** (`nowS >= 1e7` and `maxStampS < 1e7`):
   shift every timestamp in the snapshot by `deltaS = nowS - maxStampS` (clamped `>= 0`).
   The newest saved item starts at age `0` at the first real-time visit while older items
   preserve their exact relative chronological order and spacing. Mark dirty logs so the
   migrated timestamps persist on the next save.
2. **`real` save loaded under `free` clock** (`nowS < 1e7` and `maxStampS >= 1e7`):
   shift every timestamp down by `deltaS = nowS - maxStampS` (clamped `>= 0`) so the newest
   item sits at `nowS` (age `0`) instead of months in the future, preserving monotonicity
   (`createdSimS <= lastVisitedSimS`) and keeping proximity recharge and weathering functional.
3. **Same-epoch loads (`free -> free`, `real -> real`):** `deltaS = 0` — zero mutation.
   All existing `free`-mode tests and genuine multi-day `real`-mode weathering across reloads
   are untouched, and no snapshot schema fields change.

Not chosen:
- **Accepting the jump** (leaves legacy cairns/markings fully weathered on day 1 of real time
  and breaks cairn recharge when toggling the flag off).
- **Flattening all timestamps to `nowS`** (destroys relative ordering of journal entries and
  relative ages of cairns/markings).
- **Adding a required `timeDomain` field to all 7 snapshot schemas** (unneeded schema churn;
  can still be added later if a future version needs sub-threshold real-time disambiguation).

## Consequences

- `packages/sim/src/clock/timestamp-bridge.ts` provides `computeSimTimestampShiftS` and
  `shiftSimTimestamp` shared by `journal`, `markings`, `cairns`, `echo-stones`, `artifacts`,
  `gear`, and `transit/relay`.
- Reversible without data loss: if Paul prefers accepting the jump instead, removing the
  `reanchorTimestamps` call in the 7 `import*Snapshot` helpers restores raw passthrough
  immediately.
