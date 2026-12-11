---
id: web-ring-of-the-day
title: "Today's ring card, the /day address and the calendar of past days"
milestone: ideas
wave: 27
package: apps/web
owns:
  - apps/web/src/ring-of-the-day/**
depends_on: [address-ring-of-the-day]
critical_path: false
size: M
design: [51-ring-of-the-day.md]
---

## Goal

With `?flags=ring-of-the-day`, the arrival screen offers today's ring, `/day/<date>` opens that day's ring, and a calendar shows past days with the player's own progress and postcards.

Idea G1 (Ring of the day). Flag-only (`?flags=ring-of-the-day`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

`ringOfTheDay`; routing in `apps/web/src/url-sync.ts` and the Worker's page routes; the player's atlas and postcards.

## Produces

- The card with the ring's name, class and a countdown in local time.
- `/day/<yyyy-mm-dd>` and `/day/today`, redirecting to the ring's normal address with a `day` marker kept in the URL.
- The calendar panel.
- Flag file `apps/web/src/flags/web-ring-of-the-day.ts` registering `ring-of-the-day`.

## Steps

1. Tests first: `/day/today` near midnight UTC picks the right day; a future date is refused politely; the card is absent with the flag off.
2. Build; check link previews for a `/day/` link.

## Definition of done

Tests pass; tried on the preview URL; screenshots in the log.

## Out of scope

Anything shared between players.
