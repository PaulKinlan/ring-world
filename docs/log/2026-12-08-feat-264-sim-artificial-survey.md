# Log: 2026-12-08 — Sim Survey Artificial-Light Spine Inspection & Relay Repair (`#264`, PR 2)

- **Agent:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Issue:** `Refs #264` (staged on `antigravity/feat-264-sim-artificial-survey` off `origin/main@34a57a3`, incl. `#587` + `#536`)

## Summary
- Added `packages/sim/src/survey/artificial-state.ts` tracking per-world 24-segment `repairedMask` (reset automatically on `setRing`), plus deterministic rimward relay substation sites (`relaySubstationPosForSegment`, `findRepairableRelayNear`) and `repairArtificialSegment`.
- Updated `packages/sim/src/survey/survey.ts` (`surveyViewWithHit` / `surveyView`) to test upward rays against the overhead `axis-line` / `track-sun` spine before opposite-arch / open-sky fallback on `light.kind === 'artificial'` rings, returning `distanceM` + `artificial` diagnostics.
- Updated `packages/sim/src/survey/system.ts` to feed `world.clock.timeS` + `getArtificialRepairedMask(world)` into `surveyViewWithHit` and restore nearby faulted rimward relay substations when surveyed.
- Added unit tests in `packages/sim/src/survey/survey.test.ts` verifying upward `axis-line` / `track-sun` hits, rimward misses, relay substation repair clearing dead segments to `'nominal'`, and reset across ring changes.
- Temporary Draft mirror `packages/sim/src/survey/artificial-mirror.ts` matches `PR #598` (`@arcward/light`) and `PR #604` (`@arcward/core`) until both land on `main`.

## Checks
- `pnpm exec biome check packages/sim/src/survey/ packages/sim/src/index.ts`
- `pnpm --filter @arcward/sim exec tsc --noEmit -p tsconfig.json`
- `pnpm --filter @arcward/sim test`
- `node tools/check/src/cli.ts`
