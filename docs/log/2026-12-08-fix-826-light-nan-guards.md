# 2026-12-08 — Guard `@arcward/light` against non-finite inputs and degenerate radii/day lengths (`#826`)

Tool/model: `[antigravity hydrogen-l-tf-high]`

## What changed
- `packages/light/src/sanitize.ts`:
  - Added internal zero-allocation input sanitizers (`safeFinite`, `safePositive`, `safeNonNeg`, `safeAlphaRad`, `safeRadiusM`, `safeHalfWidthOverR`, `safeFract`, `safeDayFrac`).
- `packages/light/src/orbital.ts`:
  - Guarded `orbitalDayLengthS`, `orbitalDayFractionAt`, `orbitalTimeForDayFraction`, `orbitalDuskDurationS`, `orbitalLightInto`, and `orbitalPackUniforms` against non-finite inputs (`timeS`, `sNorm`, `fraction`, `tiltRad`, `phase`, `angularRadiusRad`, `widthM`) and non-positive `dayLengthS` / `radiusM`.
- `packages/light/src/squares.ts`:
  - Guarded `squaresDayLengthS`, `squaresDayFractionAt`, `squaresTimeForDayFraction`, `plateEdgeAngle` (`NaN` -> `0`, finite clamped `pOverR >= 0`), `squaresDuskDurationS` (safe `sinA / pOverR` and `1 - ratio^2`), `squaresLightInto`, and `squaresPackUniforms` against non-finite inputs and non-positive `periodS` / `count` / `radiusM` / `plateRadiusM`.
- `packages/light/src/artificial/artificial.ts`:
  - Guarded `artificialDayLengthS`, `artificialDayFractionAt`, `artificialTimeForDayFraction`, `dacos`, `artificialDuskDurationS`, `artificialLightInto`, and `artificialPackUniforms` (`art.condition` finite `[0, 1]`, safe `radiusM` / `widthM` / `angularRadiusRad` / `dayLengthS` / `timeS` / `sNorm` / `u`).
- `packages/light/src/light.test.ts` & `packages/light/src/artificial/artificial.test.ts`:
  - Added `#826` regression tests across all three schemes (`squares`, `orbital`, `artificial` `axis-line` & `track-sun`) plus `plateEdgeAngle` verifying finite outputs, unit `sunDirLocal` vectors, clamped fractions, and finite uniform blocks.

## Checks
- `pnpm --filter @arcward/light exec vitest run`: `5/5` files, `35/35` passed (`828 ms`; `lightAtInto + lightUniforms = 1.153 us/call`, `artificialLightInto + artificialPackUniforms = 1.228 us/call`).
- `pnpm exec biome check packages/light/`: `23` files checked, `0` errors.
- `pnpm exec turbo run typecheck lint --affected`: `8/8` passed (`1.452 s`).
- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
