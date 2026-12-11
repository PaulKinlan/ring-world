---
id: web-ring-repairs
title: "Find, follow and do repairs; watch the sky change"
milestone: ideas
wave: 29
package: apps/web
owns:
  - apps/web/src/ring-repairs/**
depends_on: [sim-ring-repairs]
critical_path: false
size: S
design: [55-repairs-you-can-see-from-anywhere.md]
---

## Goal

With `?flags=ring-repairs`, the atlas lists the ring's known faults, a site shows its progress, and completing a repair plays out in the sky.

Idea G5 (Repairs you can see from anywhere). Flag-only (`?flags=ring-repairs`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The repair messages; the atlas; waypoints.

## Produces

- A "Faults" page in the atlas with progress and waypoints.
- The work prompt at a site.
- The completion moment: the camera is nudged to the arch as the segment lights.
- Flag file `apps/web/src/flags/web-ring-repairs.ts` registering `ring-repairs`.

## Steps

1. Tests first: a pristine ring shows no faults page.
2. Build and check on the preview URL.

## Definition of done

Tests pass; before and after screenshots of the sky are in the log.

## Out of scope

Materials and crafting (survival, M5).
