# Log: 2026-12-08 — Additive Core Contract for `#264` Artificial-Light Survey & Segment Repairs

- **Agent:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Issue:** `Refs #264` (`contract` PR off `origin/main@a316a8b`)

## Summary
Added 100% additive, optional types and message variants to `@arcward/core` (`packages/core/src/messages.ts`) so `@arcward/sim`, `@arcward/render`, `@arcward/ui`, and `apps/web` can inspect overhead Scheme C (`axis-line` / `track-sun`) artificial-light segments via the survey pointer (`E`) and restore faulted segments cleanly across threads:
- `ArtificialSegmentFault` (`'nominal' | 'brownout' | 'flicker' | 'dead'`)
- `SurveyArtificialSegment` (`segmentIndex`, `segmentNumber`, `fault`, `conditionPct`, `health`, `offAxisM`, `repaired`)
- Optional `SurveyResult.artificial?: SurveyArtificialSegment`
- `MainToRender`: `setArtificialRepairs` (`{ repairedMask: number }`)
- `MainToSim`: `repairArtificialSegment` (`{ segmentIndex: number }`)
- `SimToMain`: `artificialRepairs` (`{ repairedMask: number }`)
- Added message verification tests in `packages/core/src/messages.test.ts`.

## Checks
- Verified with `biome check`, workspace-wide `turbo run typecheck`, `pnpm --filter @arcward/core test`, and `node tools/check/src/cli.ts`.
