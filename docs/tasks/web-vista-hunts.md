---
id: web-vista-hunts
title: "The day's hunt card, clues, and the stamped postcard"
milestone: ideas
wave: 27
package: apps/web
owns:
  - apps/web/src/vista-hunts/**
depends_on: [sim-vista-check]
critical_path: false
size: M
design: [57-vista-hunts.md]
---

## Goal

With `?flags=vista-hunts`, the player sees the day's hunt, can ask for the plainer clue, and gets a stamped postcard when a photo solves it.

Idea G7 (Vista hunts). Flag-only (`?flags=vista-hunts`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

`vistaHunt`, `checkVista`; photo mode's capture hook; postcards; the journal.

## Produces

- The hunt card and a gentle hint in photo mode ("right place, wrong time").
- A stamp on the postcard and a journal entry.
- A list of the last week's hunts, still open.
- Flag file `apps/web/src/flags/web-vista-hunts.ts` registering `vista-hunts`.

## Steps

1. Tests first: time-scrubbed photo mode previews do not count; a solved hunt cannot be solved twice.
2. Build and check on the preview URL by solving one hunt.

## Definition of done

Tests pass; a solved hunt with its postcard is in the log.

## Out of scope

Shared galleries (design 51).
