# Session log — fix-sim-worker-clock-presence-fly-guards

**Agent:** `[antigravity hydrogen-l-tf-high]` (`worldgen-terrain`)
**Branch:** `antigravity/fix-sim-worker-clock-presence-fly-guards` (`Refs #1644`)
**Scope:** Merged `packages/sim/src/{clock,presence,fly}/` from `origin/antigravity/fix-sim-atlas-presence-clock-digging-fly-guards@467c0df3` (omitting `atlas/` for `#2199` and `digging/` for `#2241`), plus defensive hardening across `packages/sim/src/{worker.ts,worker.test.ts,craft/chord/solver.ts,craft/chord/step.ts,craft/chord/chord.test.ts}` (`packages/sim/src/caves/` does not exist; caves live in `@arcward/worldgen`). Left `public.ts` removal / `index.ts`, `.wat`/`.wasm`, `packages/core`, `pnpm-lock.yaml`, and `.github/` untouched.

## What changed

1. **`packages/sim/src/clock/{clock,clock.test}.ts` (from `467c0df3`)**
   - Guarded nullish/non-object `clock` across `setTimeScale`, `setTime`, `advanceClock`, plus `±Infinity`/`-0` bounds.
2. **`packages/sim/src/fly/{fly,fly.test}.ts` (from `467c0df3`)**
   - Guarded non-object `fly`, non-finite `view.pos` components without partial mutation, and wrapped extreme `ts0`.
3. **`packages/sim/src/presence/{cluster,demo-feed,presence.test}.ts` (from `467c0df3`)**
   - Cloned `demo-feed` snapshots, blocked unsafe/prototype sector keys (`__proto__`, etc.), normalized `-0 -> +0` on `sNorm`/`uNorm`, bounded extreme `exactPos`/array sizes, and verified WASM parity.
4. **`packages/sim/src/{worker,worker.test}.ts`**
   - Guarded `init` against nullish/malformed payloads or missing `snapshots.input` / non-array `flags`, and prevented `init` after `stop()`.
   - Normalized `-0 -> +0` via `finiteZero` in `emitCraftTelemetry`.
   - Guarded `setRing`, `teleport`, `setTimeScale`, `setTime`, `setMode`, `setFlySpeed`, `followPath`, `loadAtlas`, `setWaypoint`, `clearWaypoint`, `repairArtificialSegment`, `setCraftTier`, `setCraftOptions` against non-object/array payloads, non-finite `altM`, short/non-finite `look`, unknown `debugHop.kind`, and non-finite `exportCrashReplay` `id`. Made `stop()` idempotent.
5. **`packages/sim/src/craft/chord/{solver,step,chord.test}.ts`**
   - `solver.ts`: rejected non-plain-object (`Array`/nullish) `RingSpec`, `RingPos`, `out`, `samplesOut` in `isValidChordRing`, `isFiniteRingPos`, `maxChordSpeedMps`, `offsetPosSInPlace`, `solveBallisticChord`, `planChordHop`; bounded `createChordArcSamples`; added matching velocity/output finiteness validation after `kernel.planChord()` on WASM and `solveBallisticChord` on TS so extreme/tiny `dt` overflows return `axis-clearance` parity cleanly.
   - `step.ts`: added `isValidChordPlan` validation in `engageChordDrive` and `stepChordDrive`; guarded nullish/non-object `pos`, `state`, `craft`, `out`, and `ground.heightAt`; sanitized `kernel.stepCoast` WASM outputs with `finiteOr`.
6. **Tests (`0` raw `performance.now()`):** added regression cases in `worker.test.ts` and `craft/chord/chord.test.ts` alongside ported `clock.test.ts`, `fly.test.ts`, `presence.test.ts`.

## Verification

- `pnpm --filter @arcward/sim lint` (`biome check .`): `229` files checked, `0` errors
- `pnpm --filter @arcward/sim typecheck` (`tsc --noEmit -p tsconfig.json`): PASS
- `pnpm --filter @arcward/sim exec vitest run --project node`: `46 passed | 1 skipped (47)` files, `386 passed | 1 skipped (387)` tests PASS (`src/water/capture.test.ts` pre-existing skip on `main`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`)
- `pnpm exec turbo run typecheck lint --affected`: `44/44` tasks PASS
