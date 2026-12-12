# 2026-12-12 — `fix-5322`: Re-anchor real-clock offset and day length on same-seed class swaps

- **Issue:** #5322 (`bug`, `found`, `size-S`)
- **Branch:** `antigravity/fix-5322-class-swap-ring-time`
- **Agent:** `[antigravity hydrogen-l-tf-high]` (`worldgen-terrain`)

## Root cause

In `packages/sim/src/worker.ts` (`setRing` handler), re-anchoring the real clock in `?flags=ring-real-time` mode checked only `prevRingSeed !== targetRun.world.ring?.seed`. An instant class swap (e.g. `small` -> `great`) keeps the same `seed` while changing geometry (`circumferenceM`, `widthM`, `spinMps`, `ringClass`) and `dayLengthS`, so `applyClockMode` -> `enterRealTime` never ran and `syncRingClock` continued reusing the previous ring's `ringOffsetS` and `dayS`.

## Fix

- Added `isSameRingForClock(prev, next)` in [`packages/sim/src/clock/clock.ts`](../../packages/sim/src/clock/clock.ts) comparing `seed`, `ringClass`, `circumferenceM`, `widthM`, `spinMps`, `safeDayS(spec)`, and `ringOffsetS(spec)` (identity or structural clone returns `true`; any class swap or geometry/light change returns `false`).
- Updated `setRing` in [`packages/sim/src/worker.ts`](../../packages/sim/src/worker.ts) to call `applyClockMode(targetRun)` whenever `wantedClockMode === 'real'` and `!isSameRingForClock(prevRing, targetRun.world.ring)`, and emit `writeViewSnapshot` + `sendView` immediately on synchronous (`!deferGround`) real-clock re-anchors.
- Added unit and worker regression tests in [`packages/sim/src/clock/real-time.test.ts`](../../packages/sim/src/clock/real-time.test.ts) and [`packages/sim/src/clock/worker-real-time.test.ts`](../../packages/sim/src/clock/worker-real-time.test.ts) covering same-seed `small` -> `great` swaps, `syncRingClock` persistence across subsequent ticks, and structured-cloned re-sends of the same ring.

## Verification

- `pnpm --filter @arcward/sim exec vitest run --project node src/clock/ src/worker.test.ts`
- `pnpm check --strict --browser=none` (before opening Draft PR / Part-1 audit)
