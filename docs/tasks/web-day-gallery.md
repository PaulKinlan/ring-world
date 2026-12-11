---
id: web-day-gallery
title: "The shared atlas view and the gallery page for past days"
milestone: ideas
wave: 29
package: apps/web
owns:
  - apps/web/src/day-gallery/**
depends_on: [web-ring-of-the-day, collector-day-atlas]
critical_path: false
size: M
design: [51-ring-of-the-day.md]
---

## Goal

Players see the day's ring filling in as others explore, and each past day has a gallery page of postcards and discoveries at its `/day/` address.

Idea G1 (Ring of the day). Flag-only (`?flags=ring-of-the-day`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The day atlas routes; the atlas view; postcards.

## Produces

- A "found so far" layer on the atlas and on the arch (sectors lit by how many have surveyed them).
- The gallery page with postcards, counts and the link to walk the ring.
- An "offer this postcard to today's gallery" button.

## Steps

1. Tests first: the layer is hidden when the server is unreachable; nothing shows a player name.
2. Build and check on the preview URL.

## Definition of done

Tests pass; screenshots of a live day and a frozen day are in the log.

## Out of scope

Voting or ranking of postcards.
