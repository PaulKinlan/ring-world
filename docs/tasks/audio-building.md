---
id: audio-building
title: "Procedural AudioWorklet modular building acoustics & enclosed-shelter wind muffling (#1453)"
milestone: M4
wave: 25
package: packages/audio
owns:
  - docs/tasks/audio-building.md
  - packages/audio/src/building/**
  - packages/audio/src/index.ts      # additive re-exports strictly between ./ambience/ and ./chimes/
depends_on: []
critical_path: false
size: M
design:
  - 10-digging-and-building.md
  - 25-audio.md
  - 27-survival.md
  - 30-accessibility.md
---

## Goal

Add procedural Web Audio synthesis (`AudioWorkletProcessor` `'arcward-building'`) in
`@arcward/audio` for Wave M4-C modular building placement acoustics (`timber-beam`,
`stone-wall`, `roof-slate`, `alloy-strut`, `shelter-beacon`) and enclosed-shelter wind
muffling, keeping default Explore idle cost strictly zero (`0` allocations in `process()`).

## Contract (`packages/audio/src/building/**`, exported via `@arcward/audio`)

- Constants & types (`packages/audio/src/building/types.ts`):
  - `AUDIO_BUILDING_FLAG = 'building'`
  - `BUILDING_PART_AUDIO_KINDS = ['timber-beam', 'stone-wall', 'roof-slate', 'alloy-strut', 'shelter-beacon']`
  - `BUDGET_BUILDING_AUDIO_BLOCK_MS = 0.25`
  - `BuildingAudioParams`, `BuildingAudioCueEvent`, `emptyBuildingAudioParams`, `sanitizeBuildingAudioParams`, `mergeBuildingAudioParams`, `formatBuildingCue`.
- Zero-allocation procedural voice (`packages/audio/src/building/voice.ts`):
  - `BuildingVoice`: pre-allocated polyphonic trigger pool (`8` slots) synthesizing timber thud, stone chisel/settle, slate clack, alloy resonance ping, shelter-beacon harmonic chime, and smoothed enclosed-shelter wind-muffling interior bed (`render(left, right, frames, params)`).
- Main-thread lazy handle (`packages/audio/src/building/start.ts`):
  - `startBuildingAudio(ctx, opts)` with lazy node creation (`opts.active !== true` starts dormant with `0` AudioWorklet nodes until `setActive(true)` or first `triggerPlacement()`), `setParams()`, `triggerPlacement(partKind, pan, enclosed)`, `triggerRemove(partKind, pan)`, `stats()`, `stop()` (`safeTeardownWorklet`, never closes caller `AudioContext`).

## Budgets & Checks

- `BUDGET_BUILDING_AUDIO_BLOCK_MS = 0.25` ms real CPU per 128-frame `BuildingVoice.render()` call via `@arcward/perfkit` `measureBudget` (`<= 10x` Rule-9 CI ceiling).
- Zero heap allocations inside `process()` / `render()`, zero `Math.random()`, zero `packages/core` edits, zero raw `performance.now()` in `*.test.ts`.
