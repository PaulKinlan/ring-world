# `worldgen-hero-landmark-sites` (`#5375` Wave 31)

**Author:** `antigravity gemini-flash-next` (`player-controller`)  
**Issue:** `Refs #5375, #4853` (`docs/tasks/worldgen-hero-landmark-sites.md` from `PR #5384`)  
**Branch:** `antigravity/feat-5375-worldgen-hero-landmarks`

## What changed

- **`packages/worldgen/src/landmarks/index.ts` & `public.ts`:**
  - Added pure, deterministic Hero Landmark query matching `packages/render/src/hero-landmarks/placement.ts` lattice (`HERO_LANDMARK_SITE_CELL_M = 768`, `spawnU < 0.24`), cell hashing, wrap-around circumference arithmetic, slope/ridge relief (`MAX_RELIEF_SLOPE = 0.68`, `RIDGE_TOLERANCE_M = 2.5`), submerged/river exclusion (`groundAndWaterAt`), O'Neill Option B skylight strip exclusion (`resolveHeroLandmarkBandPairs` handling omitted `bands` on `oneill-banded-v1`), `ts0 = 1e305` / `NaN` overflow safety, and zero banned `Math.*` calls (`@arcward/detmath` `dsqrt`).
  - Exported `HERO_LANDMARK_SITE_CELL_M`, `HeroLandmarkKind`, `HeroLandmarkArchetype`, `HeroLandmarkSite`, `heroLandmarksNear`, `nearestHeroLandmark`, `isHeroLandmarkPosInOneillWindow`, and `resolveHeroLandmarkBandPairs` via `packages/worldgen/src/index.ts` (`gen-exports`).
- **`packages/worldgen/src/landmarks/landmarks.test.ts`:**
  - Verified exact hash/coordinate/archetype parity with `HeroLandmarksPass`, `s = 0 / C` seam wraps (`small`, `bishop`, `great`), O'Neill Option A/B exclusion, submerged/extreme/NaN safety, and `< 0.5 ms` `@arcward/perfkit` query budget.

## Measurements

- `pnpm --filter @arcward/worldgen exec vitest run src/landmarks/landmarks.test.ts`: `5/5` passed (`360ms` suite, `414ms` total).
- `@arcward/perfkit` `measureBudget` (`heroLandmarksNear(ctx, probePos, 2_400, 32)` on `presets.great`, `found=2`): **`raw = 0.1068 ms`**, **`norm = 0.0490 ms`** (`factor = 3.67`, budget `< 0.5 ms` real / `< 5.0 ms` CI cap).
- Off-GPU `pnpm check --strict --browser=none` passed on `4a4e961f0` in `83 s` (`19/19` repo checks `16.0 s`, `14/14` Turbo tasks `0` cached `64.4 s`).
- Synced with `origin/main` (`f8177d617`, including `PR #5384` task spec + `#5389` worker caps); full `pnpm check --strict` receipt posted on `PR #5390`.
