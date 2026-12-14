# Atlas Journey Planner by Terrain, Weather & Vehicle (#5989)

- **Date:** 2026-12-14
- **Tool / Model:** `[antigravity gemini-flash-next]` (`render-trees`)
- **Issue:** `#5989`
- **Branch:** `antigravity/feat-5989-atlas-journey-planner`

## 1. Design & Reuse

Strictly scoped inside `apps/web/src/ring-atlas/**` plus this log (leaving `upcoming/`, `waypoints/`, `atlas-store/`, `packages/ui`, and `ring-atlas/types.ts` unmodified for zero cross-PR overlap):

- **Seam-safe navigation & travel speed (`../waypoints/model.ts`):** Reuses `safeSignedDeltaS`, `computeWaypointBearing`, `resolveEffectiveTravelSpeedMps`, `buildWaypointShareUrl`, `formatEtaS`, and `resolveCuratedLandmarks`. Surface/polyline travelled distance (`travelledM`) is tracked independently from shortest chord (`straightLineM`), with separate guidance (`13-fast-travel`) when long hauls (`> 500 km`) belong to fast transit (`../design/13-fast-travel.md`) rather than overland/flight planning.
- **Shared calendar/time semantics (`../upcoming/model.ts`, aligned with `#5990`):** Reuses `GameClock`, `wallMsFor`, and `formatLocalClock`. When the simulation clock is paused (`rate === 0`) or absent, game duration range (`[etaMinS, etaMaxS]`) remains explicit or blocked while real-world wall arrival reports `Unavailable (simulation paused)` (`clock_paused`).
- **Real terrain, water, light & forecast sampling:** Uses `sharedMainRingContext(spec)`, `groundFor`, `createWater`, `heroLandmarksNear`, `weatherInto` (`@arcward/worldgen`), `lightAtInto` (`@arcward/light`), and `upcomingEvents` (`@arcward/sim`). Never assumes locked vehicles (`resolveJourneyVehicleAvailability` inspects unlocked modes conservatively from craft telemetry and view mode) and never assumes clear weather when weather is missing or beyond `forecastHorizonS`.
- **Direct vs. Scenic & safety honesty:** Deduplicates real landmarks, hero sites, curated points, bookmarks, personal pins, and watched places within `150 m`, caps scenic detours at `MAX_SCENIC_STOPS = 2`, explains each attraction, omits scenic alternatives when no valid non-duplicate stop exists (or when already at destination), attempts bypass detours around blocked direct segments, and marks coarse-spaced (`> 250 m` step gap) or sampler-unavailable legs as `caution` / `unverified` (`unsampled_stretch`) so unsampled stretches are never labeled safe.
- **UI & lifecycle (`boot.ts`, `journey-ui.ts`, `journey-card.ts`):** Zero-`innerHTML` comparison cards inside `dialog.aw-atlas-dialog`, seam-aware SVG polyline overlay (`drawJourneyOnSvgMap`), `setWaypoint` leg launch, stop skipping, route cancellation preserving unrelated waypoints/pins, ArrowLeft/Right keyboard navigation, zero terrain/weather work while closed, and generation-gated async cancellation (`planJourneyAsync`) on ring switches.

## 2. Files Added / Modified

- `apps/web/src/ring-atlas/journey-types.ts` (`212` LOC)
- `apps/web/src/ring-atlas/journey-env.ts` (`377` LOC)
- `apps/web/src/ring-atlas/journey-legs.ts` (`223` LOC)
- `apps/web/src/ring-atlas/journey-option.ts` (`394` LOC)
- `apps/web/src/ring-atlas/journey-planner.ts` (`305` LOC)
- `apps/web/src/ring-atlas/journey-card.ts` (`272` LOC)
- `apps/web/src/ring-atlas/journey-ui.ts` (`569` LOC)
- `apps/web/src/ring-atlas/boot.ts` (`1868 <= 1876` LOC cap)
- `apps/web/src/ring-atlas/journey-planner.test.ts` (`549` LOC)
- `apps/web/src/ring-atlas/ring-atlas.browser.test.ts` (`495` LOC — verified in Chromium: WCAG contrast, SVG route polyline, `390x844` touch targets, `setWaypoint`)

## 3. Measurements & Checks

- **Large-ring bounded sampling (`ring-great`, `circumferenceM > 500,000 km`, quarter-ring route):**
  - Cold (incl. initial worldgen context/water setup): `137.53 ms`
  - Warm plan computation: `1.65 ms` (`62 <= 64` total samples, `horizon=beyond-horizon`, coarse-gap caution active)
- **Browser check catch:** `destSelect` uses `.aw-atlas-search-input` (preserving forced-colors & WCAG styling without colliding with `.aw-atlas-input` personal bookmark selector in `ring-atlas.browser.test.ts`).
- **Full strict check (`pnpm check --strict` with Chromium):** exact-head SHA & timing posted on PR #6047.
