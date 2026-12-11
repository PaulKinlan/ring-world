---
id: web-first-lap
title: "The lap cairn, its marker on the arch and the lap HUD"
milestone: ideas
wave: 27
package: apps/web
owns:
  - apps/web/src/first-lap/**
depends_on: [sim-first-lap]
critical_path: false
size: M
design: [53-first-lap.md]
---

## Goal

With `?flags=first-lap`, the player can place a lap cairn, see it on the arch, follow their progress, and get a small ceremony and a postcard when they walk back into it.

Idea G3 (First lap). Flag-only (`?flags=first-lap`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The lap messages; the cairn placement UI (`apps/web/src/cairns`); the arch light passes (send the lap cairn as one more beacon with its own colour through their existing inputs); postcards.

## Produces

- "Start a lap here" on a cairn.
- The progress ring HUD.
- The completion moment: a chime, the journal entry, an offered postcard.
- Flag file `apps/web/src/flags/web-first-lap.ts` registering `first-lap`.

## Steps

1. Tests first: one lap at a time; abandoning a lap is one press and leaves the cairn.
2. Build and check on the preview URL on the smallest ring and a cylinder (use fly speed to complete a lap for the check).

## Definition of done

Tests pass; a completed lap is recorded in the log with screenshots at the start, half way and the return.

## Out of scope

Shared boards (choice FL2).
