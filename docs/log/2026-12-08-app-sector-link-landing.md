# 2026-12-08 — Stage `app-sector-link-landing` (#472) behind `?flags=app-sector-link-landing`

- **Agent:** `[antigravity gemini-4-neon]`
- **Issue:** #472 (`[app-sector-link-landing] A sector link drops you in front of the best thing in that sector`, M1.6, wave 7)
- **Branch:** `antigravity/feat-472-sector-link-landing`
- **Status:** Draft PR staged cleanly inside `owns` on real `@arcward/core` `contract-explore` (#456) types while upstream dependency `worldgen-notable-features` (#458, PR #478) lands.

## Summary

Implements feature-based sector landing behind `?flags=app-sector-link-landing`, strictly inside `owns` (`apps/web/src/integration/start-view.ts`, `apps/web/src/integration/start-view.test.ts`, plus the auto-discovered flag file `apps/web/src/flags/app-sector-link-landing.ts`):

- **Contracts & temporary fallback (until #458 lands):**
  - Imports `FeatureKind`, `Feature`, and `SectorFeatures` directly from `@arcward/core` (merged in PR #466, #456). Keeps `SectorFeaturesProvider` (injectable callback for the worldgen job pool's `genSectorFeatures` job once #458 merges) and deterministic fallback `localSectorFeatures(spec, i, j)` sampling a 9×9 uncarved `baseHeightAt` lattice inside sector `(i, j)`.
- **Landing search (`apps/web/src/integration/start-view.ts`):**
  - `needsSectorLanding(address)`: applies to bare ring links (`/r/<ring>`) and sector links without coordinates (`/r/<ring>/<sector>`), while leaving links with explicit `x`/`y` coordinates or `alt` untouched.
  - `findFeatureLandingSteps` / `findFeatureLanding`: tries up to `MAX_LANDING_FEATURES = 5` ranked features in order. Around each feature, samples 6 radii (`[120, 180, 80, 240, 55, 290]` m, all strictly within `50–300 m`) × 16 azimuths with ring-wrapped `signedRingDeltaS`, screens candidates fast with uncarved `baseHeightAt` (dry, slope `<= 0.35`, clear sightline + close-in side clearance), ranks best-first, and verifies against carved `groundFor` + `resolvePlacement` (`exact && mode === 'walk'`). Sets `yaw` facing the feature (`atan2(du, ds)` matching `packages/render/src/frame/camera.ts` convention) and preserves any explicit `?look=` on the link.
  - `findSectorLandingPlace`: runs in short main-thread slices (`SLICE_MS = 4` ms via `MessageChannel`, keeping every slice well under the 50 ms task budget) with `AbortSignal` support and `obs.event('boot.sector-landing', ...)` telemetry. For bare ring links, runs `openStartForRing` to select the starting sector first, then lands in front of that sector's best feature (falling back to the default start/sector centre when no feature has a usable spot).
- **Feature flag (`apps/web/src/flags/app-sector-link-landing.ts`):**
  - Auto-discovered `FeatureFlag` (`?flags=app-sector-link-landing`). Dynamically imports `../integration/start-view.ts` in `apply(app)` so the default page bundle and `BUDGETS.firstViewMs` pay zero cost when the flag is off, and aborts the async landing `setRing` if the player interacts (`keydown`/`pointerdown`) before the search finishes.

## Checks

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/web typecheck`: passed (0 errors, both `tsconfig.json` and `tsconfig.node.json`).
- `pnpm --filter @arcward/web lint`: passed (76 files, 0 issues).
- `pnpm --filter @arcward/web exec vitest run --project node src/integration/start-view.test.ts`: **18/18 tests passed** (incl. 20 seeded rings across all 5 ring presets verifying `50–300 m` distance, `< 10°` facing, `resolvePlacement.exact && walk`, and determinism; 5-feature fallthrough & fallback; untouched coordinate/alt links & preserved `?look=`; `s = 0` seam wrap-around; bare ring links; `AbortSignal`).
- `TURBO_SCM_BASE=origin/main pnpm check`: repo checks passed + Turbo **3/3 tasks successful** (0 cached, 1m2s: `@arcward/web` typecheck, lint 76 files, 21/21 isolated + 6/6 copy-fallback test files).

## Remaining before marking Ready (once #458 merges)

1. Merge `origin/main`, replace `localSectorFeatures` fallback with the worldgen job pool's `genSectorFeatures` job.
2. Capture before/after screenshots of five sector links and verify `BUDGETS.firstViewMs` delta (`<= +200 ms`) on the preview URL per `docs/tasks/app-sector-link-landing.md`.
