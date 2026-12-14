---
id: sim-survival-pacing
title: "Play-time pacing, empty-need health fall and the ring profile in the needs model"
milestone: M5
wave: 48
package: packages/sim
owns:
  - docs/tasks/sim-survival-pacing.md
  - packages/sim/src/survival/tuning.ts
  - packages/sim/src/survival/model.ts
  - packages/sim/src/survival/pacing.test.ts
  - packages/sim/src/survival/types.ts
depends_on: [worldgen-survival-profile]
critical_path: false
size: S
design: [27-survival.md, 75-survival-mode.md]
---

## Goal

Retune the built needs model to design 75 section 4: on a temperate province at Expedition, a drink lasts about 25 minutes of play and a meal about 75; warmth and air drain only when cold or thin. An empty need lowers health over about 5 minutes. Rates multiply by the ring's `SurvivalProfile`. Needs advance only by play time (frame time with the tab visible), never by ring time (SM4).

## Consumes

- `survivalProfileOf` from `@arcward/worldgen`
- Existing `stepSurvivalState`, `DEFAULT_SURVIVAL_TUNING`

## Produces

- `stepSurvivalState(state, inputs, dtS, tuning, profile?)` (profile optional, defaults to neutral)
- `SurvivalState.cue: 'none' | 'half' | 'quarter' | 'tenth'` per need, for the cue layer
- obs events `survival.need_quarter` with the need and address

## Steps

1. Pacing test first: a scripted hour of temperate walking gives 2 to 3 drinks and about 1 meal; a pristine ring is slower, a dry ring faster; health from full to down on one empty need takes 4 to 6 minutes.
2. Change the tuning numbers; add the profile multiply; add the cue thresholds.
3. Check that no path reads `ringNowS` for need drain (exposure may still read it for light).

## Definition of done

- `pnpm check` passes; pacing test holds.
- Survival tick budget unchanged (bench).
- Switched on behind `?flags=survival` where it has a visible effect; log in `docs/log/`.

## Out of scope

- Death and waking: `sim-survival-death`. Showing cues: `ui-survival-cues`.
