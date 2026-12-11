---
id: input-flight-stick
title: "Flight stick and throttle profile on the Gamepad path"
milestone: ideas
wave: 27
package: packages/input
owns:
  - packages/input/src/flight-stick/**
depends_on: []
critical_path: false
size: S
design: [47-bring-your-own-hardware.md]
---

## Goal

A flight stick or throttle that appears as a gamepad is recognised and mapped to roll, pitch, yaw and throttle with dead zones and response curves.

Idea W7 (Bring your own hardware). Flag-only (`?flags=midi-instruments` or `?flags=flight-stick`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The gamepad source and action map in `packages/input`.

## Produces

- `detectStick(gamepad)`: by axis and button count and id string, with a small table of known devices.
- `stickToActions(gamepad, profile)`: pure, tested; throttle as an absolute axis, not a spring.
- A default profile and a per-device override shape that the bindings UI can store.

## Steps

1. Tests first with recorded gamepad snapshots: centre is zero inside the dead zone; full throttle is 1; a twist axis maps to yaw.
2. Detection and mapping.
3. A workbench page showing live axes.

## Definition of done

Tests pass; the log says which real devices, if any, were tried.

## Out of scope

WebHID (choice HW1); the craft wiring (`web-flight-stick`).
