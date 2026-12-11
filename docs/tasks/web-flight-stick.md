---
id: web-flight-stick
title: "Fly craft with a flight stick"
milestone: ideas
wave: 27
package: apps/web
owns:
  - apps/web/src/flight-stick/**
depends_on: [input-flight-stick]
critical_path: false
size: S
design: [47-bring-your-own-hardware.md]
---

## Goal

With `?flags=flight-stick`, a connected stick flies the Flycycle and the Ship, and its mapping can be seen and changed in the controls guide.

Idea W7 (Bring your own hardware). Flag-only (`?flags=midi-instruments` or `?flags=flight-stick`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

`stickToActions`; the craft input path in `apps/web/src/craft`; `apps/web/src/controls-guide`.

## Produces

- A stick section in the controls guide with live axis bars and invert toggles.
- Flag file `apps/web/src/flags/web-flight-stick.ts` registering `flight-stick`.

## Steps

1. Tests first: with no stick nothing changes; stick input and keyboard input combine without doubling.
2. Wire and check on the preview URL.

## Definition of done

Tests pass; tried with a real stick, or the issue carries a request for someone who has one.

## Out of scope

Force feedback.
