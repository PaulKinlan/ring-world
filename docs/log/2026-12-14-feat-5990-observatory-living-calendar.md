# 2026-12-14: Observatory Living Ring Calendar (#5990)

Tool: Antigravity (`gemini-4-hydrogen`, `ui-craft`).
Task: #5990 ("Observatory: show upcoming events in a living ring calendar").
Flag: `?flags=ring-alerts` (optional calendar enabled inside `Upcoming`; preserves compact list).

## What changed

### Step 2 — Simulation-backed phenomenon evaluation (`packages/sim/src/upcoming/`)
Evaluated candidates against actual simulation providers (`metadata.ts` `EVALUATED_PHENOMENA`):
- **Supported (`shadow-edge` in `shadow-edge-events.ts`):** Uses `evaluateTerminatorMicroclimateInto` (`../weather-terminator/field.ts`) + climate sampling (`climateInto`) anchored at `scanLight` half-star (`0.5`) crossings (`SHADOW_EDGE_PENUMBRA_MIN = 0.2`, `SHADOW_EDGE_TOL_S = 2` s) to locate `dusk` cooling fronts and `dawn` warming/mist/dew edges. Returns `[]` cleanly on vacuum (`atmosphere.density < 0.08`), `'wrecked'` rings, unlit zones, or altitudes above the microclimate ceiling.
- **Supported (`flowering` in `flowering-events.ts`):** Uses `seasonLookInto` + `seasonPlaceInto` + `deriveSeasonCycle` (`@arcward/worldgen`) to detect local spring `bloom` peaks (`FLOWERING_MIN_STRENGTH = 0.25`, `FLOWERING_PEAK_SHARE = 0.6`, `FLOWERING_TOL_S = 5` s) corrected by local elevation lapse rate. Returns `[]` cleanly on weak-season rings, permafrost elevations, or snowbound sites.
- **Evaluated & not scheduled (`EVALUATED_PHENOMENA`):**
  - *Meteors (`apps/web/src/meteor-shower/radiant.ts`):* purely render-time dusk/umbra visual streaks (`daylight < 0.65`) with no discrete event schedule.
  - *Tides:* no oscillating water-level simulation over time.
  - *Planetary spectacles:* optical ring light transitions already covered by `eclipse`, `first-light`, and `shadow-edge`.
- **`metadata.ts` & `public.ts`:** Added `describeForecastKind`, `occurrenceIdFor`, `nextReturnWindows` (coordinated for `#5987`), and extended `UpcomingContext` with optional `repairedMask`.

### Step 1 & Edge cases (`apps/web/src/upcoming/`, `apps/web/src/ring-alerts/`)
- **`apps/web/src/upcoming/calendar.ts` & `calendar-view.ts`:**
  - Groups occurrences by local calendar day (`YYYY-MM-DD` via `en-CA`, handling midnight and DST shifts) and watched location (`Across the ring` or place group).
  - Resolves repeating and simultaneous overlapping events with stable canonical `occurrenceIdFor` identity and marks overlapping windows (`Overlaps` badge).
  - Displays start/window text, duration (`Moment`, `6 min`, `1 h 20 min`), `In progress` state, meaningful strength percentages (omitted on `first-light` / `season-turn`), forecast horizon, and `Forecast` vs `Estimate` badges with published timing error bounds.
  - Computes place-specific directions (`Distance · Cardinal · ETA` via `computeWaypointBearing`) and `"Set waypoint"` ONLY for place-specific events (`!ringWide`), never for ring-wide `season-turn`.
  - Explicitly distinguishes **no forecast data** (`disabled` / `unavailable` / `timeout` / `loading`) from **no event** (`ready` with `0` events).
  - Preserves the compact 10-line list (`Compact list` toggle) and keeps the calendar optional (`Hide calendar` / `Enable calendar` lazily saved under `arcward.upcoming.watch.v1:prefs:v1`).
  - Provides keyboard-accessible agenda navigation (`ArrowDown` / `ArrowUp` / `Home` / `End`) and small-screen stacked agenda styling (`@media (max-width: 640px)`).
  - Coordinates naturalist visits with `#5987` via `arcward:upcoming-visit` (`Field note` action on `migration` / `flowering` / `season-turn`) and listens for `arcward:upcoming-watch-request` without editing `apps/web/src/field-guide/**`.
- **`apps/web/src/upcoming/model.ts` & `boot.ts` & `forecast-client.ts`:**
  - Added `explainClockState` explaining clearly why real-world arrival times are unavailable when paused or unready and how previews relate to `ringRealTime`.
  - Cleanly cancels pending `forecastMigrations` RPCs and resets sampled clock rate on ring switches; prunes deleted watches immediately.
- **`apps/web/src/ring-alerts/model.ts` & `boot.ts`:**
  - Hardens `planAlerts` against `ring.realTime === false` or non-finite mappings, iteratively settles `advancePastQuiet` across spring-forward and fall-back DST shifts (so quiet-end lands cleanly on target hour), and deduplicates ring-wide / repeated alerts in both `planAlerts` and `reconcile`.
  - Preserves zero-prompt behavior until explicit click and keeps calendar usable offline and when permission is denied.

## Measured simulation timing bounds & search cost (`@arcward/sim` Node unit tests)

Measured via `pnpm --filter @arcward/sim exec vitest run --project node src/upcoming/`:
- **Shadow-edge (`small`, `amber-hollow`, `h=120m` vs `stepTerminatorWeather`):**
  - `dusk`: `startErr = 0.66 s`, `endErr = 1.34 s` (published bound `±5 s`)
  - `dawn`: `startErr = 0.37 s`, `endErr = 1.63 s` (published bound `±5 s`)
- **Flowering peak (`orbital`, `amber-hollow`, `h=120m` vs `seasonLookInto`):**
  - `peak = 0.896`, `predStrength = 0.896`, `obsPeakInWindow = true` (published bound `±5 s`)
- **Migration live evolution (`small`, stepped `stepEcologySim`):**
  - Predicted `[45927..55751]`, observed peak `55860` (`windowDrift = 108.7 s`, within published `Estimate` bound `±689 s` at horizon)
- **8-place × 7-kind full calendar search (3 days, `bishop`):** `6.57 ms` total (`factor 1.53`); `upcoming.test.ts` single-place 3-day `bishop`: `0.33 ms` (`factor 1.59`, budget `5 ms`); `forecastMigrations` 8-place 3-day: `0.49 ms` (`factor 2.99`, budget `8 ms`).

## Off-GPU Check Summary (`--strict --browser=none`)

- `pnpm check passed on 6591c3741 in 62 s` (`repo checks: passed in 5.0 s`, `11/11` Turbo tasks in `56.1 s`, `@arcward/web:test:node` `434/434` files `2,562/2,562` tests, `@arcward/sim:test:node`, `@arcward/collector:test:node`, `bundle-budget: passed`).
- Browser tests (`boot.browser.test.ts`, `section.browser.test.ts`) queued for Part-2 `[chromium-slot]`.
