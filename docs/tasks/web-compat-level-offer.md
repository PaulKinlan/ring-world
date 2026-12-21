---
id: web-compat-level-offer
title: "Start the game at the compatibility level when full WebGPU is missing"
milestone: ideas
wave: 28
package: apps/web
owns:
  - apps/web/src/compat-request/**
depends_on: [render-compat-level]
critical_path: false
size: S
design: [50-reach-more-machines.md]
---

## Goal

A visitor whose machine has only a compatibility adapter gets the game at the compatibility
level, with a short note saying it is a simpler picture, in place of today's "not yet"
line on the help panel.

Decision `2026-12-20-build-a-compatibility-level`. Behind `?flags=compat-level`, off by
default until Paul has seen it.

## Consumes

The probe in `apps/web/src/compat-request`; the compatibility level; the help panel (add
from outside, as `watch.ts` already does; do not import `gpu-help/panel.ts`).

## Produces

- With the flag, a compatibility-only adapter restarts the renderer at that level.
- The note, with a link back to the help page.
- Event `web.gpu.compat_level` when it starts.
- Flag file `apps/web/src/flags/web-compat-level-offer.ts` registering `compat-level`.

## Steps

1. Tests first with fake adapters: a core adapter never takes this path; with the flag off
   the panel says what it says today.
2. Build; try it with the container recipe.

## Definition of done

`pnpm check` passes; screenshots of the game at the compatibility level are in the log.

## Out of scope

Turning the flag on by default.
