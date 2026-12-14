---
id: render-survival-cues
title: "Frost and vignette cues for cold, thirst and thin air"
milestone: M5
wave: 48
package: packages/render
owns:
  - docs/tasks/render-survival-cues.md
  - packages/render/src/survival-cues/**
depends_on: []
critical_path: false
size: S
design: [27-survival.md, 75-survival-mode.md, 30-accessibility.md, 34-rendering-pipeline.md]
---

## Goal

A small screen-space pass for the body cues in design 75 section 4: frost creeping from the edges when cold, a soft vignette when thirsty or short of air. Driven by three numbers in the frame uniforms; off when all are zero; obeys reduced motion and an off switch.

## Consumes

- Frame uniforms and post chain conventions in `packages/render/src/frame`

## Produces

- `createSurvivalCuesPass(device, opts)` with `set({ cold, thirst, air }: 0..1)`; zero cost when all are 0

## Steps

1. Pass with a workbench page showing each cue at four levels.
2. Hero and laptop settings within budget (design 34).

## Definition of done

- `pnpm check` passes.
- Under 0.15 ms on the laptop tier.
- Needs a real GPU: timings and screenshots on a real adapter, or `needs-gpu-check` label.
- Switched on behind `?flags=survival` where it has a visible effect; log in `docs/log/`.

## Out of scope

- Deciding when to show: the sim's `cue` field via `web-survival-start`.
