# 2026-12-08: fix 1.58-sigma per-species threshold in place.test.ts (#449)

Agent: Antigravity (`gemini-4-neon`). Fixes #449.

## What changed

- `packages/worldgen/src/life/placement/place.test.ts` (`agrees within 10% between measured placed count and integrated speciesDensity over a 1 km square`):
  - Replaced the flat `relErr < 0.1` check at `e >= 250` (which is only `1.58σ` for a Bernoulli/Poisson count at `e = 250`, ~`11.4%` false-failure probability when terrain or water changes shift the sampled square) with `Math.abs(m - e) < Math.max(0.1 * e, 3.5 * Math.sqrt(e))`.
  - Floors the per-species sampling tolerance at `3.5σ` (`< 0.05%` false-fail rate, matching the `3.5–3.8σ` convention used in the quadrant-prefix test directly below) while still enforcing the strict `10%` bound whenever `e >= 1,225` and on the combined `totalMeasured` vs `totalExpected` check (`> 5.5σ`).
  - Added `expect(checkedSpecies).toBeGreaterThan(0)` so the per-species loop can never pass vacuously, and included species index / measured / expected values in the assertion label.

## Verification

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/worldgen lint` & `typecheck`: clean (92 files, 0 issues).
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/life/placement/place.test.ts`: **9/9 passed** (`7.93s`).
- `TURBO_SCM_BASE=origin/main pnpm check`: **9/9** affected Turbo tasks passed in `42.1s` (`@arcward/worldgen`, `@arcward/sim`, `@arcward/web` typecheck, lint, Node + Chromium tests).
