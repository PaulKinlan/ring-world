---
id: ui-survival-cues
title: "Need cues, black-out screen and the Check yourself view"
milestone: M5
wave: 48
package: packages/ui
owns:
  - docs/tasks/ui-survival-cues.md
  - packages/ui/src/panels/survival/**
  - packages/ui/src/index.ts  # additive re-export only
depends_on: []
critical_path: false
size: M
design: [27-survival.md, 75-survival-mode.md, 30-accessibility.md, 67-ui-house-style.md]
---

## Goal

Replace the always-on vitals panel with the cue layer of design 75 (SM3): a short text line and caption at each threshold (half, quarter, tenth), the black-out screen on death, and a "Check yourself" view with the four needs, health, temperature, air and pack. A setting shows meters all the time. Plain-data events only; no `@arcward/sim` import.

## Consumes

- Survival HUD event detail from the sim (`SURVIVAL_HUD_EVENT`), extended with `cue` per need

## Produces

- `mountSurvivalCues(root, opts)`; `SurvivalCuesApi { setAlwaysMeters(on: boolean); openCheckYourself(); showBlackout(wakeLabel: string) }`

## Steps

1. Tests first: each cue appears once per crossing, with text and caption; no colour-only signals; reduced motion; forced colours; screen reader announces politely.
2. Rework the existing panel into the Check yourself view.

## Definition of done

- `pnpm check` passes; WCAG 2.2 AA contrast.
- Dormant under 0.01 ms, active under 0.1 ms (`measureBudget`).
- Switched on behind `?flags=survival` where it has a visible effect; log in `docs/log/`.

## Out of scope

- Frost and vignette: `render-survival-cues`. Sounds: existing `packages/audio/src/survival`.
