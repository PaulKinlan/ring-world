---
id: web-signal-fires
title: "Build and light a fire; see your fires on the arch"
milestone: ideas
wave: 27
package: apps/web
owns:
  - apps/web/src/signal-fires/**
depends_on: [sim-signal-fires, render-signal-fires]
critical_path: false
size: S
design: [52-signal-fires-on-the-arch.md]
---

## Goal

With `?flags=signal-fires`, the player can light a fire where they stand, feed it, and see all their own fires on the arch and in a short list.

Idea G2 (Signal fires on the arch). Flag-only (`?flags=signal-fires`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The sim messages and the pass; the tool dock (`apps/web/src/tool-dock`).

## Produces

- A "Light a fire" action and a "Feed" prompt near a fire.
- A list of your fires with time left and a waypoint button.
- Flag file `apps/web/src/flags/web-signal-fires.ts` registering `signal-fires`.

## Steps

1. Tests first: the action is refused with a reason at the limit; fires survive a reload.
2. Build and check on the preview URL at night.

## Definition of done

Tests pass; screenshots of a near fire and of two fires on the arch are in the log.

## Out of scope

Other players' fires.
