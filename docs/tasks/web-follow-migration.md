---
id: web-follow-migration
title: "The journey page, the herd on the arch and the last-page postcard"
milestone: ideas
wave: 28
package: apps/web
owns:
  - apps/web/src/follow-migration/**
depends_on: [sim-migration-journey]
critical_path: false
size: M
design: [58-follow-the-migration.md]
---

## Goal

With `?flags=follow-migration`, the journal offers the season's journeys; joining one shows the herd on the arch, the next stage and when; finishing gives a last page and a postcard.

Idea G8 (Follow the migration). Flag-only (`?flags=follow-migration`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The journey messages; the arch light inputs for a marker; the journal UI; postcards.

## Produces

- The journey page with stages and local times.
- The herd marker and a waypoint to the next stage.
- Flag file `apps/web/src/flags/web-follow-migration.ts` registering `follow-migration`.

## Steps

1. Tests first: times are local; one journey at a time.
2. Build and check on the preview URL with the M3 flags on, using time controls to visit two stages.

## Definition of done

Tests pass; screenshots at two stages are in the log.

## Out of scope

Notifications (design 46).
