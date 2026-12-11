---
id: collector-ring-repairs
title: "Shared repairs: many players' work adds up, and the result is permanent"
milestone: ideas
wave: 29
package: apps/collector
owns:
  - apps/collector/src/ring-repairs/**
  - apps/collector/migrations/*ring_repairs*
depends_on: [sim-ring-repairs]
critical_path: false
size: M
design: [55-repairs-you-can-see-from-anywhere.md]
---

## Goal

For a ring's public world, the server totals the work done on each fault, completes the repair when the total is reached, and tells everyone.

Idea G5 (Repairs you can see from anywhere). Flag-only (`?flags=ring-repairs`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

Identity (#4859), rate limits (#4862), the M4 region and op-log design (22).

## Produces

- `POST /r/:ring/repairs/:fault/work`, `GET /r/:ring/repairs`.
- Server-side checks: the fault exists on that ring; work per identity per hour is capped; completion is recorded once.
- A notice to connected players when a repair completes.

## Steps

1. Tests first: forged fault ids refused; caps hold; two simultaneous completions record one.
2. Build.

## Definition of done

Tests pass in the Workers runner; two browsers on the preview see a repair complete together.

## Out of scope

Rewards or rankings for contributors.
