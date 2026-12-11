---
id: input-device-orientation
title: "Device orientation as a look source"
milestone: ideas
wave: 27
package: packages/input
owns:
  - packages/input/src/orientation/**
depends_on: []
critical_path: false
size: S
design: [43-magic-window.md]
---

## Goal

Turn the browser's device orientation events into a smooth look direction that the existing input pipeline accepts, correct in portrait and both landscapes.

Idea W2 (Magic window). Flag-only (`?flags=magic-window`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The look-source interface touch look uses in `packages/input`, as merged.

## Produces

- `orientationToQuat(alpha, beta, gamma, screenAngle)`: pure, unit tested.
- `createOrientationLook({ target, onLook })` with `start(currentYaw)`, `recentre()`, `stop()`; relative heading; smoothing with a stated time constant.
- A workbench page that draws a horizon and compass rose from the phone's attitude.

## Steps

1. Tests first: known angle triples in each screen orientation give the expected forward and up vectors; `start` produces no jump; gimbal positions (phone flat, phone vertical) are stable.
2. The maths, then the source, then smoothing.
3. The workbench page.

## Definition of done

Tests pass; the workbench page was tried on a real phone in portrait and landscape and a screenshot is in the log, or the log says no phone was available and the issue carries a request for one.

## Out of scope

Buttons, links and the flag (`web-magic-window`).
