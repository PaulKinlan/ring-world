# 2026-12-09 — fix-1812-sim-worker-fly-clock-guards

- **Author:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Issue:** `#1812` (`found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-1812-sim-worker-fly-clock-guards`

## Summary of Changes
1. **`packages/sim/src/worker.ts`**
   - Wrapped `tickOnce()` body in `try/finally { obs.end(span); }` so a throwing system never leaks an open `sim.tick` obs span when `replay === null`, and guarded non-finite `wheelDelta` before `replay.record()`.
   - Added runtime payload guards on `setRing`, `teleport`, `followPath`, and `setMode` channel handlers.
   - Checked finiteness of `cur.s + ds`, `cur.u + du`, `cur.h + dh` inside `applyDebugHop()` `'offset'` *before* switching to `'fly'` or drying water state.
2. **`packages/sim/src/fly/fly.ts`**
   - Pre-scaled extreme finite axes (`maxAxis > 1e100`) ahead of `Math.hypot()` so huge inputs preserve direction instead of overflowing to `Infinity`.
   - Checked finiteness of `pos.s + dS`, `pos.u + dU`, `pos.h + dH` before mutating `view.pos`.
   - Hardened `applyWheel()` to ignore non-finite `wheelDeltaPx` and recover from corrupted non-finite `fly.speedLog10`.
3. **`packages/sim/src/clock/clock.ts`**
   - Guarded `advanceClock()` against non-finite/`<= 0` `clock.scale`, non-finite `dtS * scale`, and `clock.timeS + delta` float64 overflow.
4. **`packages/sim/src/core/world.ts`**
   - Restricted `setMode()` to `'walk' | 'fly'` and guarded `teleport()`/`setRing()` against null/missing `pos`/`look` and degenerate `ring.circumferenceM`.
5. **Tests:** Added regression tests in `worker.test.ts`, `fly.test.ts`, `clock.test.ts`, and `sim.test.ts`.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/sim typecheck`: PASS
- `pnpm --filter @arcward/sim lint`: PASS (`191` files, `0` issues)
- `pnpm --filter @arcward/sim exec vitest run --project node src/worker.test.ts src/fly/ src/clock/ src/core/`: **8/8 files, 61/61 tests PASS** (`3.89 s`, `sim tick (clock + fly): 0.83 us` vs `500 us` budget)
- `pnpm --filter @arcward/sim exec vitest run --project chromium-isolated src/core/worker.browser.test.ts`: **1/1 file, 3/3 tests PASS** (`3.95 s`)
