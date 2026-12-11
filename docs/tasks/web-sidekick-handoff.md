---
id: web-sidekick-handoff
title: "Hand-off on tab close and take-back with replay"
milestone: sidekick
wave: 21
package: apps/web
owns:
  - apps/web/src/sidekick/handoff/**
depends_on: [collector-sidekick-do, sim-sidekick-entity]
critical_path: false
size: M
design: [39-ai-sidekicks.md]
---

## Goal

The client side of SK5 (39 section 7): hand the sidekick to the server when you leave and take it back when you return.

All sidekick work stays behind `?flags=sidekick` and must not displace M3.

## Produces

Hand-off on `pagehide` / long `visibilitychange` (with `sendBeacon` fallback) or on command; snapshot of only the task area's edits; take-back replays the op log and reports what was done; `/r/` requires the opt-in switch.

## Steps

1. Tests: no double runner after reopen; `/r/` with the switch off uploads nothing.
2. Report line ('Flattened 3 of 4 areas, stuck at the river').

## Definition of done

Round trip works on the preview.

## Out of scope

Push notifications (later).

## Notes

Owner checks and owner tokens need the server-issued identity from #4859 (40 section 6). Until it lands, keep the check behind an interface and only run on private `/r/` worlds; do not enable server-run or shared-world sidekicks before #4859 closes.
