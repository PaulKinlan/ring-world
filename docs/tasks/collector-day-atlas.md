---
id: collector-day-atlas
title: "A shared atlas for the day's ring, frozen at midnight UTC"
milestone: ideas
wave: 29
package: apps/collector
owns:
  - apps/collector/src/day-atlas/**
  - apps/collector/migrations/*day_atlas*
depends_on: [address-ring-of-the-day]
critical_path: false
size: M
design: [51-ring-of-the-day.md]
---

## Goal

The server counts which sectors and features of the day's ring have been surveyed and by how many people, serves that as one small document, and freezes it when the day ends.

Idea G1 (Ring of the day). Flag-only (`?flags=ring-of-the-day`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

Server-issued identity (issue #4859) and rate limiting (#4862); the collector's D1; the M4 shared-world plan in design 22.

## Produces

- `POST /day/:date/survey` (sector id and feature id only; ids are checked against the ring, no free text) and `GET /day/:date/atlas`.
- Freeze at the end of the day; frozen days are cacheable for ever.
- Offered postcards: `POST /day/:date/postcard` storing an image reference with checks on size and type.

## Steps

1. Tests first: unknown ids refused; one identity counts once per feature; writes to a frozen day refused.
2. Schema, routes, the freeze.

## Definition of done

Tests pass in the Workers runner; load estimate for 1,000 players in the log.

## Out of scope

The page that shows it.
