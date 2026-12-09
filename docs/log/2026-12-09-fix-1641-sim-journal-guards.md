# 2026-12-09 — Fix sim/journal short-range teleport odometer exclusion, non-finite pos/circumference guards, flag/ring teardown & importSnapshot hardening (#1641)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Issue:** Closes #1641
- **Branch:** `antigravity/fix-1641-sim-journal-guards`

## Summary

Fixed four concrete correctness bugs in `packages/sim/src/journal/{state.ts,log.ts}` with zero per-tick heap allocations:

1. **Short-range `teleport()` odometer exclusion (`state.ts`):** Detected explicit teleports (`view.prev === view.pos` away from `rt.lastPos`) via `posClose`, so short-range teleports (`<= JOURNAL_TELEPORT_SKIP_M = 500 m`, e.g. quick-jump / overlook / respawn) never inflate `distanceTraveledM`.
2. **Non-finite `view.pos` & `circumferenceM` guards (`state.ts`):** Guarded `!isFiniteRingPos(pos)` and `!Number.isFinite(C) || !(C > 0)` in `stepFieldJournal` and cleared `rt.hasLastPos = false`, preventing a transient `NaN`/`Infinity` pose from poisoning `rt.lastPos` or dropping subsequent valid steps.
3. **Clean anchor/log reset on flag-disable or `world.ring === null` (`state.ts`):** Cleared `existing.hasLastPos = false` when `?flags=field-journal` is absent (avoiding phantom odometer jumps on re-enable) and cleared `lastRing`/`log` when `world.ring === null` (avoiding stale log reuse if the same `RingSpec` is re-attached).
4. **Hardened `importSnapshot` validation (`log.ts`):** Rejected `nextSeq >= Number.MAX_SAFE_INTEGER`, `e.seq >= Number.MAX_SAFE_INTEGER`, and non-boolean `e.pinned` (preventing `'false' -> true` coercion and safe-integer increment overflow).

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/sim run typecheck`: PASS
- `pnpm --filter @arcward/sim run lint`: PASS
- `pnpm --filter @arcward/sim exec vitest run --project node src/journal/journal.test.ts`: **1/1 file, 6/6 tests PASS** (`idle = 0.020 us/tick` vs `5 us` budget; `active(512) = 0.080 us/tick` vs `50 us` budget)
