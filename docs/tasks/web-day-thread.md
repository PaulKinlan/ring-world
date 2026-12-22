---
id: web-day-thread
title: "Come back to what you left: fire, grove and today's ring in one thread"
milestone: ideas
wave: 27
package: apps/web
owns:
  - apps/web/src/day-thread/**
depends_on: [web-signal-fires, web-seed-carrying, web-ring-of-the-day]
critical_path: false
size: M
design: [79-come-back-tomorrow.md, 52-signal-fires.md, 56-seed-carrying.md, 51-ring-of-the-day.md]
---

## Goal

A player who leaves a fire or a grove comes back to it: the front page opens there, a short note says what changed, and a fire is offered once a day. It joins three finished features that are off by default without turning each on by itself.

## Consumes

`attachSignalFires`, `attachSeedCarrying`, `ringOfTheDay`, `dayHref`, `navigateRingUrl`, `spectacleDayFraction`, the render worker's `__arcwardSignalFiresPort`.

## Produces

- Flag `day-thread`, on by default on solo rings (`?flags=no-day-thread` switches it off).
- The `arcward:day-mark` window event (`day-thread/marks.ts`), sent when a fire is lit or fed and a grove is planted or removed.
- The save `arcward.day-thread.v1`.

## Steps

1. Tests first: the saved record, where the front page leads, the note's words, when a fire is offered.
2. Announce marks from signal fires and seed carrying; draw saved ones without their panels.
3. The card, the flag, then a full visit and return in the running game.

## Definition of done

Unit tests pass; a visit, a fire and a return a day later are shown in the pull request; a visit with nothing saved loads neither feature.

## Out of scope

Shared worlds (`/w/`), notifications (`ring-alerts`), turning on `ring-real-time`.
