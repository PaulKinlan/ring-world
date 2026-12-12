# 2026-12-11 fix-5053-upcoming-migrations

Tool: Antigravity (opus-5.5-high), swarm worker `light`. Issue #5053, step B. Step A was the
additive contract PR #5171 (`forecastMigrations` / `migrationForecast` in `@arcward/core`).

## What I did

The Upcoming panel (`?flags=ring-alerts`) now lists "The migration reaches <place>" where
ecology is on.

- `packages/sim/src/ecology/state.ts`: new `getEcologyGridTimeS(world)`. It returns the game time
  that the live grid's `stepIndex` stands for, which is `lastClockS - pendingSteps * stepGameS`.
  Scheduled steps move `lastClockS` forward before they run, so the grid trails it. It returns
  null when the grid is dormant.
- `packages/sim/src/upcoming/forecast.ts`:
  - `migrationForecastContext(world)` builds a ring context plus the live grid and its time.
  - `forecastMigrations(ctx, req)` answers a request from `upcomingEvents(..., ['migration'])`.
  - Places are capped at `MAX_FORECAST_PLACES` (16) and passings at 1..8 per place (default 2).
    Places without a string id are skipped. A bad window or position gives empty passings.
  - Without a grid the answer is `available: false`, with the request's id echoed back.
- `packages/sim/src/worker.ts`: `forecastMigrations` is added to `IN_TYPES`, and the handler
  always replies with `migrationForecast`. Before init, or while ecology is off, the reply is
  `available: false`, so the page never waits on a worker that cannot answer.
- `apps/web/src/upcoming/boot.ts`:
  - `askMigrations` sends the watched places and the window before the page-thread searches
    start, so both run at once. It then awaits the reply by id, for up to 2 s
    (`forecastTimeoutMs` option).
  - There is one `migrationForecast` listener per worker channel. It is released on `stop()`.
  - Nothing is asked when ecology is off, nothing is watched, or `app.sim` has no `on`.
  - When the reply is unavailable or the wait times out, no lines are lost: the list is drawn
    without migrations.
- `apps/web/src/upcoming/model.ts`: new `migrationEvents(place, passings)`. It checks the
  worker's numbers (finite times, end not before start, strength kept to 0..1) and turns each
  passing into an `UpcomingEvent` for `buildLines`.
- Design 46 is updated: an "As built" paragraph on migrations replaces the "not there yet" item.

## Tests

- `packages/sim/src/upcoming/forecast.test.ts`, 5 tests:
  - unavailable without a grid;
  - matches `upcomingEvents` place by place (and finds migrations);
  - clamping and bad input;
  - cost;
  - `migrationForecastContext` is null while ecology is off and reads the live grid when on.
- `packages/sim/src/worker.test.ts`: the worker answers with the same id. The answer is
  unavailable before init, and lists the place with ecology on.
- `apps/web/src/upcoming/model.test.ts`: `migrationEvents` and the resulting line, for example
  "The migration reaches Ridge cairn | in 5 min · 19:35".
- `apps/web/src/upcoming/boot.browser.test.ts`, with a fake worker channel that answers on a later
  task:
  - the request carries the place, the window and `maxPerPlace`;
  - the migration line appears ("in 20 min · 19:50");
  - unavailable and silent answers drop only that line;
  - `stop()` releases the listener;
  - with ecology off, nothing is asked.

## Measurements

`forecastMigrations` for 8 places over a 3-day window, on the small amber-hollow ring with a
2,048-cell grid (the default `maxCells`), using `measureBudget` in `forecast.test.ts`:
**1.36 ms per request**, runner factor 1.12. My budget is 8 ms, and the test fails only at
80 ms. The answer runs on the worker's message handler between ticks.

## Left for later

- The forecast is read from the grid as it stands (design 46: "a forecast, not a promise").
- Part two of design 46 (notifications while the game is closed) still waits on #5052.
