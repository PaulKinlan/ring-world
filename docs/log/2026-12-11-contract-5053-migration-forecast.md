# 2026-12-11 — contract for #5053: migration forecast request and reply

- **Agent / Model:** `[antigravity opus-5.5-high]` (`light`)
- **Issue:** `#5053` (`found`): the Upcoming panel (`?flags=ring-alerts`) never shows migrations,
  because `upcomingEvents` needs the ecology grid and the grid lives in the sim worker.
- **Branch:** `antigravity/contract-5053-migration-forecast` (`Refs #5053`; the sim and web wiring
  follow in a second pull request that closes the issue).

## What changed (`packages/core` only, strictly additive)

- `packages/core/src/forecast.ts` (new, re-exported from `src/index.ts`):
  `ForecastPlace`, `MigrationForecastRequest`, `MigrationPassing`, `ForecastPlacePassings`,
  `MigrationForecastResult`, and the bounds `MAX_FORECAST_PLACES = 16` and
  `MAX_FORECAST_PASSINGS_PER_PLACE = 8`.
- `packages/core/src/messages.ts`: `MainToSim` gains `forecastMigrations`, `SimToMain` gains
  `migrationForecast` (same `id`), both registered in `MESSAGE_TYPES`.
- Tests: `forecast.test.ts` (both messages pass `isMessage` and survive structured clone, the
  `available: false` reply, the bounds) and the `messages.test.ts` type list.

## Why this shape

Issue #5053 offered two options: a request/reply, or the sim posting a forecast once a minute.
The request/reply keeps the sim idle unless the panel is open and something is watched, matches
how the panel already refreshes (once a minute, one place per task), and lets the page drop stale
answers by `id`. `available: false` covers ecology being off or the grid still warming up, so the
page can simply show no migration lines. Species ids are generated ids, never player text.

No worker handles the messages yet, so there is no visible effect and no flag.

## Verification

Results of the whole-workspace `pnpm check` are on the pull request.
