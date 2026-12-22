---
id: render-ring-pulse
title: "Draw a pulse of light running round the ring"
milestone: ideas
wave: 28
package: packages/render
owns:
  - packages/render/src/ring-pulse/**
depends_on: []
critical_path: false
size: M
design: [82-arrival-and-ring-pulse.md]
---

## Goal

With `?flags=ring-pulse`, a render pass draws a flash of light that leaves one place both ways round the ring, climbs both sides of the arch, meets on the far side and comes home.

## Produces

- `RingPulsePass` with `setPulse` and `setReducedMotion`: one draw call while a pulse is out, none otherwise.
- `ringPulseTiming` and `ringPulseSeenAt`: how long the trip is shown for, and when each part of the arch is seen to light up.

## Definition of done

Browser tests show the light higher up the arch later in the trip, hidden by nearer ground, picked up part way when handed over late, and even under reduced motion.

## Out of scope

Sound, words and keys (`web-ring-pulse`).
