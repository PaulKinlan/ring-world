---
id: web-ring-pulse
title: "Send light round the ring with Shift+O"
milestone: ideas
wave: 28
package: apps/web
owns:
  - apps/web/src/ring-pulse/**
  - apps/web/src/flags/ring-pulse.ts
depends_on: [render-ring-pulse]
critical_path: false
size: M
design: [82-arrival-and-ring-pulse.md]
---

## Goal

With `?flags=ring-pulse`, Shift+O, a button or the Tools dock sends the light. Three short captions say how long light really takes, when the halves meet and when it is home.

## Produces

- The flag `ring-pulse`, off by default, and its Tools dock entry.
- A bridge to the render worker that keeps the pulse for a pass that loads later.
- A soft sound that obeys mute.

## Definition of done

Browser tests cover one trip at a time, the captions, typing in a field, the Tools dock and a ring change.

## Out of scope

Turning it on by default: Paul decides after trying it.
