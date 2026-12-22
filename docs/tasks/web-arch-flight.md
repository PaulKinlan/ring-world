---
id: web-arch-flight
title: "Fly anywhere along the arch, then look back at where you started"
milestone: ideas
wave: 28
package: apps/web
owns:
  - apps/web/src/arch-flight/**
depends_on: []
critical_path: false
size: M
design: [80-fly-along-the-arch.md]
---

## Goal

A player who has walked to three landmarks and looks up at the arch can hold E and fly to the place they are looking at in one unbroken move. On landing the camera turns to show where they started.

## Consumes

`followPath`, `teleport`, `setMode` (`@arcward/core` messages); `resolvePlacement` (`@arcward/sim`); `sampleCoarse`, `groundFor` (`@arcward/worldgen`); `intersectArchCylinder` (`apps/web/src/quick-jump`).

## Produces

- `planArchFlight(spec, from, fromLook, to, groundFromM, groundToM)`: the flight as keyframes.
- `attachArchFlight(app)`: the offer, the flight and the look back.
- `watchLandmarks(app, onReached)`, `nextLandmark(spec, features, eye, log)`: what earns the flight.
- Flag file `apps/web/src/flags/web-arch-flight.ts` registering `arch-flight`.

## Steps

1. Tests first for the path: ends where asked, never meets ground, star or plates, never turns fast, on every ring class and cylinder.
2. The aim, the landing and the page.
3. Fly it in the running game.

## Definition of done

Tests pass; one flight watched from start to end in the running game is in the log.

## Out of scope

Choosing the route by hand, flying with friends, and new sound for the flight.
