---
id: web-year-scrub
title: "A year ring on the time dial, and the year as a clip"
milestone: ideas
wave: 28
package: apps/web
owns:
  - apps/web/src/year-scrub/**
depends_on: [render-season-preview]
critical_path: false
size: M
design: [59-watch-a-year-pass.md]
---

## Goal

With `?flags=year-scrub`, photo mode's time dial gains a year ring; turning it shows the seasons; "Save the year" makes a short clip.

Idea G9 (Watch a year pass). Flag-only (`?flags=year-scrub`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

`SeasonPreview`; the photo mode dial and its viewing-time state; `apps/web/src/clip-capture`.

## Produces

- The year ring, with the date and season named.
- Auto-play and the clip export.
- A "sit" action that settles the camera and opens photo mode.
- Flag file `apps/web/src/flags/web-year-scrub.ts` registering `year-scrub`.

## Steps

1. Tests first: leaving photo mode returns to the real date; reduced motion disables auto-play and the fade; scrubbed views do not count for hunts or journeys.
2. Build and check on the preview URL with the M3 flags on.

## Definition of done

Tests pass; a saved year clip is attached to the pull request.

## Out of scope

Changing the world's real clock.
