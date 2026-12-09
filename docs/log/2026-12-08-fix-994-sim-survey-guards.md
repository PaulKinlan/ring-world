# 2026-12-08 — Issue #994 (`packages/sim/src/survey/{arch,survey}.ts`)

**Agent:** `[antigravity hydrogen-l-tf-xhigh]`
**Closes:** `#994`

## Problem
While auditing `packages/sim/src/` (`#3004`), found non-finite input bugs in `packages/sim/src/survey/`:
1. `packages/sim/src/survey/survey.ts`: `bandRaySpan(u0, du, halfW, maxDistM)` returned `[0, maxDistM]` when `du` or `u0` was `NaN` (`Math.max(0, NaN) === 0`, `Math.min(maxDistM, NaN) === maxDistM`), causing `surveyViewWithHit` with non-finite `yaw`/`pitch`/`pos` to call `raycastGround` / `firstWaterOnRay` with `[NaN, NaN, NaN]` instead of returning `{ kind: 'sky' }`; `groundSurveyRangeM` returned `NaN` for `radiusM: NaN`.
2. `packages/sim/src/survey/arch.ts`: `intersectRingArch` omitted `Number.isFinite` checks on `R`, `W`, `C`, and `minDistM` (`Infinity > 0` passed); `sectorCoordsAt` did not guard non-finite `absSM`, `uM`, or `spec` dimensions, causing `encodeSector` in `sectorNameAt` to throw `RangeError` on non-finite `uM` (and on non-finite `absSM` once `PR #964` propagates `NaN` from `floorMod`).

## Changes
- `packages/sim/src/survey/arch.ts`: guarded `R`/`W`/`C`/`minDistM` with `Number.isFinite` in `intersectRingArch`; validated finite positive `spec` bounds and sanitized non-finite `absSM`/`uM` (clearing `-0`) in `sectorCoordsAt`.
- `packages/sim/src/survey/survey.ts`: guarded `spec.radiusM` in `groundSurveyRangeM`, added finite positive guards in `bandRaySpan` and `firstWaterOnRay`, guarded entry (`view.pos`, `yaw`, `pitch`, `spec`) in `surveyViewWithHit`, and validated `wet.pos`/`wet.t` and `groundHit.pos`/`groundHit.distM` finiteness before formatting `sectorNameAt`.
- `packages/sim/src/survey/survey.test.ts`: added failing-first tests covering `groundSurveyRangeM`, `sectorCoordsAt`/`sectorNameAt`, `intersectRingArch`, and `surveyView` with `NaN`/`Infinity` inputs.

## Verification
- TDD red before fix: `pnpm --filter @arcward/sim exec vitest run --project node src/survey/survey.test.ts` (`1 failed | 9 passed`).
- `pnpm biome check packages/sim/src/survey/`: `5` files checked, `0` errors.
- `pnpm --filter @arcward/sim exec vitest run --project node`: `23 passed | 1 skipped (24)` files, `199 passed | 1 skipped (200)` tests (`2.73 s`; `water/capture.test.ts` skipped on Node).
- `pnpm --filter @arcward/sim exec vitest run --project chromium-isolated`: `1 passed (1)` file (`src/core/worker.browser.test.ts`), `3 passed (3)` tests (`3.81 s`).
- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm turbo run typecheck lint --force`: `50/50` tasks successful (`3.499 s`).
