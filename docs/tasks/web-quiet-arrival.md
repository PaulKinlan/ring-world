---
id: web-quiet-arrival
title: "Open on the ring's name over a quiet view"
milestone: ideas
wave: 28
package: apps/web
owns:
  - apps/web/src/first-light/**
  - apps/web/src/flags/first-light.ts
depends_on: []
critical_path: false
size: M
design: [82-arrival-and-ring-pulse.md]
---

## Goal

A link that names only a ring opens on the view alone, with the name of the ring and two facts about it. The panels come back after 6.5 seconds or at the first key, click or scroll.

## Produces

- The arrival title inside `first-light`, which is on by default.
- First Light reads the opened link, not the address the game rewrites after five seconds, so slow devices and phones get the dawn too.
- The prompt says that dawn is near until it arrives, in place of a number that never counted down.

## Definition of done

Browser tests cover what is held back, the telemetry notice staying in view, each way it ends, and the links it must leave alone.

## Out of scope

New onboarding steps.
