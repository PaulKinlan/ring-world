---
id: web-pressure-signal
title: "Record compute pressure next to frame times"
milestone: ideas
wave: 27
package: apps/web
owns:
  - apps/web/src/pressure/**
depends_on: []
critical_path: false
size: S
design: [45-cool-before-it-stutters.md]
---

## Goal

Every desktop session records the machine's pressure state alongside frame time, so we can see whether pressure warns of frame drops.

Idea W5 (Cool before it stutters). Flag-only (`?flags=pressure-governor`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

`PressureObserver` (check which sources Chrome exposes today and record that in the log); `@arcward/obs` metric names in `packages/core/src/metric-names.ts`.

## Produces

- `watchPressure(cb)` with `{ state, source, at }`, a no-op where the API is missing.
- Metric `web.pressure.state` (0 to 3) sampled once a second, and a count of transitions.
- A short query in the log for the admin dashboard that lines pressure up against slow frames.

## Steps

1. Tests first: missing API is a no-op; states map to 0 to 3; the observer stops when the page is hidden.
2. Build; switch on behind `?flags=web-pressure-signal`.
3. If a metric name must be added to `packages/core`, do that in a separate additive `contract` pull request.

## Definition of done

Tests pass; the metric arrives in the dev collector; the flag was tried on the preview URL.

## Out of scope

Changing quality (`web-pressure-governor`).
