# Log: 2026-12-08 — Sim Survey Artificial-Light Spine Inspection & Relay Repair (`#264`, PR 2)

- **Agent:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Issue:** `Refs #264`

## Summary
- Removed the temporary draft mirror and wired `@arcward/light` (`inspectArtificialAxisRay`, `ARTIFICIAL_SEGMENTS`, `artificialSegmentMasksInto`) + `@arcward/core` (`SurveyResult.artificial`, `repairArtificialSegment`, `artificialRepairs`) directly.
- Added `packages/sim/src/survey/artificial-state.ts` tracking per-world 24-segment `repairedMask` (reset automatically on `setRing`), plus deterministic rimward relay substation sites (`relaySubstationPosForSegment`, `findRepairableRelayNear`) and `repairArtificialSegment`.
- Updated `packages/sim/src/survey/survey.ts` (`surveyViewWithHit` / `surveyView`) to test upward rays against the overhead `axis-line` / `track-sun` spine before opposite-arch / open-sky fallback on `light.kind === 'artificial'` rings, returning `distanceM` + `artificial` diagnostics.
- Updated `packages/sim/src/survey/system.ts` to feed `world.clock.timeS` + `getArtificialRepairedMask(world)` into `surveyViewWithHit`, restore nearby faulted rimward relay substations when surveyed, and emit `{ type: 'artificialRepairs', repairedMask }` in `world.outbox` when repairs change.
- Updated `packages/sim/src/worker.ts` to accept `repairArtificialSegment` messages (emitting `artificialRepairs` when changed) and emit cleared `artificialRepairs` (`0`) across ring switches when prior repairs existed.
- Added unit tests in `packages/sim/src/survey/survey.test.ts` and `packages/sim/src/worker.test.ts`.

## Checks
- `pnpm exec biome check packages/sim/src/survey packages/sim/src/index.ts packages/sim/src/worker.ts packages/sim/src/worker.test.ts docs/log/2026-12-08-feat-264-sim-artificial-survey.md` — PASS (0 fixes)
- `pnpm --filter @arcward/sim run typecheck` — PASS (`tsc --noEmit`)
- `pnpm --filter @arcward/sim exec vitest run --project node` — PASS (**19/19 non-skipped files, 153/153 tests in `2.56 s`**; `water/capture.test.ts` skipped by repo suite)
- `pnpm --filter @arcward/sim exec vitest run --project chromium-isolated --reporter=verbose` — PASS (**1/1 file, 3/3 tests in `3.64 s`**)
- `node tools/check/src/cli.ts` — PASS
