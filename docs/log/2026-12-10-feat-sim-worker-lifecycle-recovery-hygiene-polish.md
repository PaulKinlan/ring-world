# 2026-12-10: Harden `@arcward/sim` worker lifecycle, replay recovery, and message validation

- **Author:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-worker-lifecycle-recovery-hygiene-polish`
- **Scope (`3` files):**
  - `packages/sim/src/worker.ts`
  - `packages/sim/src/worker.test.ts`
  - `docs/log/2026-12-10-feat-sim-worker-lifecycle-recovery-hygiene-polish.md`

## What changed

1. **Stop-before-init & idempotent shutdown (`packages/sim/src/worker.ts`):**
   - Track an outer `disposed` flag across the worker runtime lifecycle. Calling `stop()` before `init` now sets `disposed = true`, preventing a late `init` message from constructing a world or scheduling `setTimeout` ticks.
   - `stop()` now clears `run.timer = undefined` and sets `run = undefined` idempotently so repeated `stop` calls cannot leak handles or throw.
2. **Defensive `init` & view snapshot validation (`packages/sim/src/worker.ts`):**
   - Guard `init(msg)` against nullish/non-object `msg` or `msg.snapshots` and filter non-string entries out of `msg.flags` (ignoring non-array `msg.flags`).
   - Hardened `writeViewSnapshot` with `Object.hasOwn(VIEW_MODE, v.mode)` and finite guards for `timeS`, `yaw`, `pitch`, and `fovRad` so malformed view states cannot poison the shared snapshot slot or throw prototype-lookup surprises.
3. **Crash-replay isolation (`packages/sim/src/worker.ts`):**
   - Wrapped `r.replay.snapshot()` + `encodeCrashReplay(...)` in `try/catch` inside `emitReplaySnapshot` (sanitizing non-finite `id` to `0`) so a replay serialization error emits an empty fallback reply instead of masking a real `stepWorld` crash or leaving `exportCrashReplay` callers hanging.
   - Isolated `resetReplayAnchor` inside `try/catch` so post-teleport / post-ring-swap recovery cannot crash the message pump.
4. **Control message validation (`packages/sim/src/worker.ts`):**
   - `setRing` now rejects array/non-object `spec` or `spawn` and requires finite positive `circumferenceM` and `widthM`.
   - `teleport` rejects array/non-object `pos`.
   - `applyDebugHop` now returns a `boolean` indicating whether a hop actually succeeded; unknown `hop.kind` or rejected hops no longer emit spurious `view` frames or reset the replay anchor.
   - `repairArtificialSegment` validates `Number.isSafeInteger(m.segmentIndex)`.
5. **Regression tests (`packages/sim/src/worker.test.ts`):**
   - Added unit coverage for `stop()`-before-`init`, missing `snapshots`, non-array `flags`, invalid `setRing` dimensions, unknown `debugHop` kind (confirming zero spurious `view` posts), non-finite `exportCrashReplay` `id`, and idempotent double `stop()`.

## Verification

- `./node_modules/.bin/biome check --write packages/sim/src/worker.ts packages/sim/src/worker.test.ts`: **2 files checked, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/worker.test.ts`: **1/1 file, 14/14 PASS (`515 ms`)**
- `node tools/check/src/cli.ts`: **17/17 PASS**
