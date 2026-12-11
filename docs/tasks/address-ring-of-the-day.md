---
id: address-ring-of-the-day
title: "The ring for a date"
milestone: ideas
wave: 27
package: packages/address
owns:
  - packages/address/src/daily/**
depends_on: []
critical_path: false
size: S
design: [51-ring-of-the-day.md]
---

## Goal

Any UTC date maps to one ring key, the same everywhere, chosen from a pool that makes a good first impression.

Idea G1 (Ring of the day). Flag-only (`?flags=ring-of-the-day`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

`@arcward/rng`; ring key and spec helpers in `packages/address` and `packages/ringspec`.

## Produces

- `ringOfTheDay(dateUTC: string): RingKey` and `dayOf(now): string`.
- The pool rules from design 51 as data, with a test over 1,000 consecutive days: no repeat within 365 days, class mix within the stated shares, every ring passes the spec validator.
- Names used in the pool are Arcward's own (no names from other works, issue #4855).

## Steps

1. Tests first as above, plus date edge cases (leap day, year end).
2. Build; print the next 14 days in the log.

## Definition of done

Tests pass; the 14 day table is in the log.

## Out of scope

Any page or server.
