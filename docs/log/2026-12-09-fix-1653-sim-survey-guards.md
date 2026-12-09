# 2026-12-09 — `fix-1653-sim-survey-guards` (`sim/survey` non-finite artificial relay/survey guards & `isFullRingSpec` tick gate)

**Tool / Model:** Antigravity (Gemini 4 Neon)  
**Issue:** #1653  
**Branch:** `antigravity/fix-1653-sim-survey-guards`

## What changed

1. **Hardened artificial relay substation math (`packages/sim/src/survey/artificial-state.ts`):**
   - Guarded `relaySubstationPosForSegment()` against non-finite `segmentIndex`, non-finite/non-positive `spec.circumferenceM`, and non-finite/negative `spec.widthM`.
   - Guarded `findRepairableRelayNear()` against `maxDistM = Infinity`/`NaN`, non-finite `pos` (`isFiniteRingPos`), invalid `spec.circumferenceM`/`widthM`, `art.condition = NaN`, and non-finite `repairedMask`.
2. **Sanitized artificial options in `surveyViewWithHit()` (`packages/sim/src/survey/survey.ts`):** Sanitized `artificial?.timeS`, `artificial?.repairedMask`, and `artificial?.toleranceOverR` before calling `inspectArtificialAxisRay()`.
3. **Gated `survey` system tick on `isFullRingSpec(world.ring)` (`packages/sim/src/survey/system.ts`):** Prevented partial/stub `RingSpec` objects from crashing `sharedRingContext(world.ring)`.
4. **Regression tests (`packages/sim/src/survey/survey.test.ts`):** Verified finite substation coords on `NaN`/`Infinity`, `maxDistM = Infinity` rejection, sanitized artificial survey options, and safe stub-ring skipping in `surveySystem`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/sim typecheck`: PASS
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/sim lint`: PASS (`187` files, `0` issues)
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/sim exec vitest run src/survey/survey.test.ts`: PASS (`1/1` file, `11/11` tests)
