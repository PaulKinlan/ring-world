---
id: web-pressure-governor
title: "Step quality down on sustained pressure, in automatic mode only"
milestone: ideas
wave: 27
package: apps/web
owns:
  - apps/web/src/pressure-governor/**
depends_on: [web-pressure-signal]
critical_path: false
size: S
design: [45-cool-before-it-stutters.md]
---

## Goal

With `?flags=pressure-governor`, sustained `serious` or `critical` pressure steps the quality level down ahead of frame drops, and it steps back up after a minute of calm.

Idea W5 (Cool before it stutters). Flag-only (`?flags=pressure-governor`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

`watchPressure`; the governor in `apps/web/src/four-tier-quality` (wait for issue #4603 to be on, or feed today's High and Low switch and say so).

## Produces

- `pressureAdvice(history, now)` returning `-2 | -1 | 0 | +1`: pure, unit tested, with the thresholds from design 45.
- One input into the existing governor; a one-line note to the player when it acts.
- Flag file `apps/web/src/flags/web-pressure-governor.ts` registering `pressure-governor`.

## Steps

1. Read a week of `web.pressure.state` data first and put the finding in the log. If pressure does not lead frame drops, stop and say so on the issue.
2. Tests first: a hand-picked level is never changed; no oscillation on a square-wave signal; step-up needs 60 s of calm.
3. Wire in and try on a laptop.

## Definition of done

Tests pass; the data finding is logged; tried on the preview URL.

## Out of scope

GPU temperature (no web API exists).
