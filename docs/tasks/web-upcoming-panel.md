---
id: web-upcoming-panel
title: "The \"Upcoming\" list and watched places"
milestone: ideas
wave: 27
package: apps/web
owns:
  - apps/web/src/upcoming/**
depends_on: [sim-upcoming-events]
critical_path: false
size: S
design: [46-the-ring-keeps-time.md]
---

## Goal

With `?flags=ring-alerts`, a panel lists what is about to happen at the places the player watches, with times in their local time and a button to set a waypoint.

Idea W6 (The ring keeps time while you are away). Flag-only (`?flags=ring-alerts`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

`upcomingEvents`; cairns, camp and waypoints from `apps/web/src/cairns` and `waypoints`.

## Produces

- A panel with up to ten lines, refreshed each minute.
- Watch and unwatch on a cairn or waypoint; stored locally.
- Flag file `apps/web/src/flags/web-upcoming-panel.ts` registering `ring-alerts`.

## Steps

1. Tests first: times are shown in local time; an event in progress says "now"; no watched places shows a one-line hint.
2. Build and check on the preview URL.

## Definition of done

Tests pass; a screenshot with real upcoming events is in the log.

## Out of scope

Notifications.
