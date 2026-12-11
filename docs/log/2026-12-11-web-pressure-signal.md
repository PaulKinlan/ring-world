# 2026-12-11 web-pressure-signal (#4902)

Claude Code (Fable 5.2). Task `docs/tasks/web-pressure-signal.md`, idea W5 "Cool before
it stutters", design `docs/design/45-cool-before-it-stutters.md`. Pull request 4988.

## What was built

- `apps/web/src/pressure/watch.ts`: `watchPressure(cb)` calls back with
  `{ state, source, at }` from the browser's `PressureObserver`, at most once a second.
  It does nothing where the API is missing or refused, and disconnects while the page is
  hidden. `pressureLevel(state)` maps nominal, fair, serious, critical to 0, 1, 2, 3.
  `pressureSources()` lists what the browser can report.
- `apps/web/src/pressure/record.ts`: `recordPressure({ obs })` sends
  - gauge `web.pressure.state` (0 to 3), set once a second while the page is visible;
  - counter `web.pressure.transitions`, +1 per change of state;
  - events `web.pressure.start` (first reading) and `web.pressure.change`
    (`{ from, to, level, source }`), which carry the exact time of each change.
- `apps/web/src/flags/web-pressure-signal.ts`: switches it on with
  `?flags=web-pressure-signal`. Off by default. It records only; nothing changes quality
  (that is `web-pressure-governor`, #4903, which waits for a week of data).
- No `packages/core` change: the names sit outside the shared metric table
  (`classifyMetric` gives null), so they are recorded and sent and the HUD ignores them.
- No browser storage, so nothing to add to `SAVE_SPECS`.

## Which sources Chrome exposes today

`PressureObserver.knownSources` is `["cpu"]` in Chromium 158 (the build in this container,
checked in the running page on 2026-12-11) and in Chrome's own documentation (shipped in
Chrome 125, desktop only). There is no `thermals` source, as design 45 feared. The signal
is therefore CPU pressure only; whether it leads GPU-bound frame drops is exactly what the
week of recording has to show. The code observes every source the browser lists, so a new
source would be picked up without a change, and records the first one that reports.

## Checked

- Tests first (16, Node): missing API is a no-op; states map to 0 to 3; observing stops
  when the page is hidden and starts again when shown; a refused `observe` is silent;
  transitions are counted but the first reading is not; nothing is sampled while hidden.
  Watched them fail (modules missing) before writing the code.
- In the real page: `pnpm dev`, headless Chromium 158 with software WebGPU,
  `/r/amber-hollow?q=low&flags=web-pressure-signal`. The dev collector received
  `web.pressure.start` (`critical`, source `cpu`: the container is saturated by software
  rendering) and one `web.pressure.state` count record a second with value 3, in the
  same session as `render.interval` windows.

- On the preview (`a8bba4d6-arcward.kinlan-test.workers.dev`, commit 03d6b3f) with the
  flag: in 45 s the page posted `web.pressure.start`, `web.pressure.change`,
  `web.pressure.transitions` and `web.pressure.state` to the collector. No real GPU or
  thermal load was available here, so the values themselves mean nothing yet.
- `pnpm check` passed on 03d6b3f (214 s).

## The query: pressure against slow frames

Per session, from the admin API (`docs/ops/admin.md`; add `--preview`/`db=preview` for a
preview). Both commands take the same `session` and `since`:

```
# pressure, one row a second: t (epoch ms) and value (0 to 3)
/admin/api/counts?name=web.pressure.state&session=<id>&since=7d&limit=1000
# frame intervals, one window about every 5 s: t, p50, p95, p99, max
/admin/api/perf?name=render.interval&thread=render&session=<id>&since=7d&limit=1000
# the exact moments the state changed
pnpm -s logs events --remote --name 'web.pressure.*' --session <id> --since 7d --json
```

To line them up, bucket both by `floor(t / 5000)`: take the maximum pressure value and the
`render.interval` p95 of each bucket. Pressure "leads" when a bucket at 2 or more comes
before the first bucket whose p95 is over 1.5 refresh intervals (25 ms at 60 Hz, the
slow-frame detector's threshold). Sessions that have the signal at all:
`/admin/api/events?name=web.pressure.start&since=7d`.

In production, `hist` and `count` records go to Analytics Engine, which samples; per
session queries fall back to D1 overflow rows and may be thin. The events are always in
D1, so the transition times are reliable even where the per-second rows are not.

## Left for later

- The flag is off by default, so only links that carry it record anything. A week of
  useful data needs it on by default for desktop; that is a choice for Paul (flag defaults
  were left alone here, as asked).
- `web-pressure-governor` (#4903) is not started.
