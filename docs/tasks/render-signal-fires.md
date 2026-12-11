---
id: render-signal-fires
title: "Fires near and far: flame on the ground, a point on the arch"
milestone: ideas
wave: 27
package: packages/render
owns:
  - packages/render/src/signal-fires/**
depends_on: [sim-signal-fires]
critical_path: false
size: M
design: [52-signal-fires-on-the-arch.md]
---

## Goal

A fire nearby is a fire: flame, glow on the ground, smoke. The same fire seen from across the ring is a warm point on the arch, visible at night and faint by day.

Idea G2 (Signal fires on the arch). Flag-only (`?flags=signal-fires`); it must not displace M3 work (`docs/plan/2026-12-11-ideas-schedule.md`).

## Consumes

The beacon and cairn light passes (`packages/render/src/signal-cairns`, `landing-beacons`) and the hearth effect (`shelter-hearth`): reuse their code paths, do not fork them; `PASS_ORDER`.

## Produces

- `SignalFiresPass` with `setFires(near[], far[])`; far fires clustered before upload.
- Budget: 0.1 ms hero GPU for 4 near and 2,000 far fires.
- Fires peak just under the HDR highlight threshold (design 42).

## Steps

1. Tests first: zero fires costs zero draws; a far fire lands on the right spot of the arch (check against the overview projection); clustering merges fires within one arch pixel.
2. Build; workbench page with a ring of fires.

## Definition of done

Tests and budget pass; workbench screenshots at night and day in the log. **Needs a real GPU:** fires on the arch read as warm points, not noise, at 1440p.

## Out of scope

Lighting a fire (`web-signal-fires`).
