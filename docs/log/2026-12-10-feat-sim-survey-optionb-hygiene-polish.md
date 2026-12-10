# 2026-12-10 — `sim/survey` Option B Overhead Skylight Honesty, Relay Land-Strip Snapping, Overflow-Safe Wrapping & Provider Exception Isolation

- **Author:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-survey-optionb-hygiene-polish`
- **Scope:** `packages/sim/src/survey/{option-b.ts,survey.ts,artificial-state.ts,system.ts,public.ts,survey.test.ts}` + this log (`7` files, zero edits to `packages/core`, `packages/sim/src/index.ts`, `apps/web/`, prior logs, or `pnpm-lock.yaml`).

## What Changed

1. **Pure leaf `packages/sim/src/survey/option-b.ts` (`@arcward/core` only):**
   - Added `SURVEY_OPTION_B_WINDOW_MARGIN = 0.04` (matching `sim/{gear,cairns,echo-stones,markings}`).
   - Added `resolveSurveyOptionBBandPairs(ring)` — normalizes defaulted `ends === 'caps' && generator === 'oneill-banded-v1'` (`3L+3W` -> `3` pairs), even `bands` (`6 -> 3`), odd `bands` (`3 -> 3`), Option A `bands < 2` (`0`), and open rings (`0`).
   - Added overflow-safe `wrapSurveyAbsS`, zero-alloc `wrapSurveyPosInto`, `normaliseSurveyPosSafe`, `isSurveySNormOnOptionBWindow` (default `margin = 0` for exact transparent far-arch skylight geometry), `isSurveyPosOnOptionBWindow`, and zero-alloc `snapSurveyPosToLandStripInto`.
2. **Option B overhead skylight honesty & glass-bay water suppression (`survey.ts`):**
   - When an overhead cylinder intersection (`archHit`) falls inside an O'Neill Option B transparent skylight window (`isSurveySNormOnOptionBWindow(ctx.spec, archHit.sNorm)`), `surveyViewWithHit` honestly reports `{ kind: 'sky' }` instead of fake rock/grass terrain from `sampleCoarse`.
   - `surfaceWater` suppresses surface water over Option B glass skylight bays with `0` `waterAt` calls and wraps `water.waterAt(...)` in `try / catch`.
   - `firstWaterOnRay` uses zero-alloc overflow-safe `wrapSurveyPosInto` and `surveyViewWithHit` uses `normaliseSurveyPosSafe` for `startPos` so huge `ts0` never overflows.
   - Wrapped `raycastVolume`, `raycastGround`, `inspectArtificialAxisRay`, and `sampleCoarse` in `try / catch`, and guarded `ctx.spec.light?.kind === 'artificial' && ctx.spec.light.artificial` (and `world.ring.light?.kind === 'artificial'` in `system.ts`).
3. **Option B relay substation land-strip snapping & overflow guards (`artificial-state.ts`):**
   - `relaySubstationPosForSegment` snaps all 24 artificial-light rimward relay substations off Option B transparent glass skylight bays onto safe solid land strips via `snapSurveyPosToLandStripInto` (zero change on open Ringworlds or Option A cylinders), uses `normaliseSurveyPosSafe`, and guards nullish `spec`.
   - `findRepairableRelayNear` guards nullish `spec` / `spec.light` and wraps query `pos` into reusable `_wrappedQueryPos` via `wrapSurveyPosInto` before `deltaPosS`.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/sim/src/survey/`: **7 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/survey/`: **1/1 file, 13/13 PASS (`859 ms`)**
