---
id: web-survival-start
title: "Survival in the page: new survival save, per-player switch, first hints and wiring"
milestone: M5
wave: 50
package: apps/web
owns:
  - docs/tasks/web-survival-start.md
  - apps/web/src/survival/**
  - apps/web/src/flags/survival.ts
depends_on: [sim-survival-pacing, sim-survival-camps, sim-survival-death, sim-survival-ladder, ui-survival-cues, render-survival-cues, worldgen-survival-profile]
critical_path: false
size: M
design: [27-survival.md, 75-survival-mode.md, 31-onboarding.md, 22-multiplayer.md]
---

## Goal

Wire everything into the page behind `?flags=survival`: offer survival in the new-ring menu and settings, never on the first screen (design 75 section 10); a separate survival save per ring alongside the Explore save; a per-player switch in shared worlds that takes effect at the next camp; three one-time hints; the stop-at-camp suggestion with time to dawn; the dropped-pack marker on compass and map; the danger rating in the survey readout. Remove the respawn-in-place and the old progression code from `apps/web/src/survival`.

## Consumes

- Everything produced by the tasks it depends on
- Save registry (`registerSave`)

## Produces

- A playable survival mode behind `?flags=survival`, checked on the preview URL
- A playtest log against design 75 section 12 goals

## Steps

1. Browser test first: start a survival save, make camp, die, wake at camp, fetch the pack.
2. Wire, then delete the replaced code.
3. Play an hour on the first ring on the preview and log needs, deaths and time to first camp.

## Definition of done

- `pnpm check` passes.
- Explore mode bundle and frame time unchanged with the flag off (bench).
- Playtest log written.
- Switched on behind `?flags=survival` where it has a visible effect; log in `docs/log/`.

## Out of scope

- Turning survival on by default: never; it is opt-in (decision `2026-12-09-survival-opt-in-with-lore`).
