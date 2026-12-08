# 2026-12-08 — `app-sector-link-landing` (#472)

- **Agent:** `[antigravity gemini-4-neon]`
- **Issue:** #472 (`[app-sector-link-landing] A sector link drops you in front of the best thing in that sector`, M1.6, wave 7)
- **Branch:** `antigravity/feat-472-sector-link-landing`
- **Status:** Ready for review — wired directly to merged `contract-explore` (#456, `@arcward/core`) and `worldgen-notable-features` (#458, `@arcward/worldgen` `sectorFeatures` + `genSectorFeatures` job-pool contract), gated behind `?flags=app-sector-link-landing`.

## Summary

Implements feature-based sector landing strictly inside `owns` (`apps/web/src/integration/start-view.ts`, `apps/web/src/integration/start-view.test.ts`, plus the auto-discovered flag file `apps/web/src/flags/app-sector-link-landing.ts`):

- **Real `@arcward/core` + `@arcward/worldgen` wiring (zero local mirrors):**
  - Imports `Feature`, `FeatureKind`, `SectorFeatures`, `GenJob`, and `GenResult` from `@arcward/core` and `sectorFeatures` from `@arcward/worldgen`.
  - Exports `SectorFeatureJobPool` and `sectorFeaturesFromPool(pool, priority?)` to dispatch `{ kind: 'genSectorFeatures', ringKey, i, j }` through a worldgen `JobPool<GenJob, GenResult>` off the main thread; falls back cleanly to direct `sectorFeatures(ctx, i, j)` when no pool is supplied.
- **Landing search (`apps/web/src/integration/start-view.ts`):**
  - `needsSectorLanding(address)`: applies to bare ring links (`/r/<ring>`) and sector links without coordinates (`/r/<ring>/<sector>`), leaving links with explicit `x`/`y` coordinates or `alt` untouched.
  - `findFeatureLandingSteps` / `findFeatureLanding`: tries up to `MAX_LANDING_FEATURES = 5` ranked features in order. Around each feature, samples 6 radii (`[120, 180, 80, 240, 55, 290]` m, all strictly within `50–300 m`) × 16 azimuths with ring-wrapped `signedRingDeltaS`, screens candidates with uncarved `baseHeightAt` (dry, slope `<= 0.85` / ~40° within sim's 45° walkable limit with gentle-slope preference in `rankSpot`, clear sightline + close-in side clearance), ranks best-first, and verifies against carved `groundFor` + `resolvePlacement` (`exact && mode === 'walk'`). Sets `yaw` facing the feature (`atan2(du, ds)`) and preserves any explicit `?look=` on the link.
  - `findSectorLandingPlace`: runs in short main-thread slices (`SLICE_MS = 4` ms via `MessageChannel`, keeping every slice well under the 50 ms task budget) with `AbortSignal` support and `obs.event('boot.sector-landing', ...)` telemetry. For bare ring links, runs `findStartPlace` first to pick the starting sector, then lands in front of that sector's best feature (falling back cleanly to the default start/sector centre when no feature has a usable spot).
- **Feature flag (`apps/web/src/flags/app-sector-link-landing.ts`):**
  - Auto-discovered `FeatureFlag` (`?flags=app-sector-link-landing`). Dynamically imports `../integration/start-view.ts` in `apply(app)` so the default page bundle and `BUDGETS.firstViewMs` pay zero cost when the flag is off, and aborts the async landing `setRing` if the player interacts (`keydown`/`pointerdown`) before the search finishes.

## Checks

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/web typecheck`: passed (0 errors, both `tsconfig.json` and `tsconfig.node.json`).
- `pnpm --filter @arcward/web lint`: passed (91 files, 0 issues).
- `pnpm --filter @arcward/web exec vitest run --project node src/integration/start-view.test.ts`: **18/18 tests passed** in 5.82 s (20 real seeded rings across all 5 presets using `@arcward/worldgen` `sectorFeatures` in 3.62 s ≈ 181 ms/ring incl. `openStartForRing`, verifying `50–300 m` distance, `< 10°` facing, `resolvePlacement.exact && walk`, and determinism; 5-feature fallthrough & fallback; untouched coordinate/alt links & preserved `?look=`; `s = 0` seam wrap-around; bare ring links; `JobPool` `genSectorFeatures` dispatch; `AbortSignal`).
- `TURBO_SCM_BASE=origin/main pnpm check`: repo checks passed + Turbo **3/3 tasks passed** in 38.8 s (0 cached: `@arcward/web` typecheck, lint 91 files, 26/26 isolated + 9/9 copy-fallback = 59/59 tests).
