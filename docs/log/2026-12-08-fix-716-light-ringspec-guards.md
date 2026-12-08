# 2026-12-08: Fix artificial axis ray normalization, spectacle non-finite/degenerate guards, and ringspec guards (#716)

**Tool / model:** Antigravity (Gemini 4 Neon)  
**Issue:** #716  
**Branch:** `antigravity/fix-716-light-ringspec-guards`

## What was fixed

1. **`packages/light/src/artificial/inspect.ts`:**
   - Normalized `dir` via `@arcward/detmath` `dsqrt` inside `inspectArtificialAxisRay` so non-unit rays compute accurate `distanceM` and `maxDistM` bounds.
   - Rejected non-finite `dir`, `origin.{sNorm,uM,hM}`, `maxDistM`, `hitToleranceOverR`, and `spec.radiusM` before intersection so `NaN` cannot bypass `>` checks and return hits with `offAxisM: NaN` or `segmentIndex: NaN`.
   - Clamped `fract` via `unitFract` into `[0, 1)` (eliminating `fract(-1e-17) === 1.0` float64 wrap) and guarded non-finite `art.condition`, `sNorm`, and `timeS` in `artificialSegmentDiagnostic`.
2. **`packages/light/src/artificial/artificial.ts`:**
   - Guarded non-finite `condition`, `timeS`, and `sNorm` in `artificialSegmentMasksInto`, `artificialFlickerInto`, and `artificialSegmentHealth`.
3. **`packages/light/src/spectacle.ts` & `packages/light/src/light.ts`:**
   - Guarded non-finite `absS`, `dayS`, `plates.count <= 0`, `spec.radiusM <= 0`, `star.angularRadiusRad`, and `orbit.tiltRad` in `nextSpectacle`, `ringSpectacles`, `spectacleDayFraction`, and `spectacleOnsetFraction`; normalized fractional wraps cleanly into `[0, 1)`.
   - Guarded `normS(absS, circumferenceM)` in `light.ts` against non-finite / non-positive inputs and `floorMod(-1e-17, C) === C`.
4. **`packages/ringspec/src/generate.ts`:**
   - Guarded `quantiseCircumference` and `spinFor` against non-finite/negative inputs.
   - Sanitized non-finite / negative channels in `tintStarColor` and `tintRGB` normalization.
5. **Tests:** Added regression tests in `packages/light/src/artificial/inspect.test.ts`, `packages/light/src/spectacle.test.ts`, and `packages/ringspec/src/class-atmosphere.test.ts`.

## Checks

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/light run typecheck && lint && test`: PASS
- `pnpm --filter @arcward/ringspec run typecheck && lint && test`: PASS
