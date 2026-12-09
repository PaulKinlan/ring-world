---
id: audio-transit
title: "Procedural AudioWorklet maglev transit hum, viaduct wind, tunnel echo & station chimes (#1598)"
milestone: M4
wave: 25
package: packages/audio
owns:
  - docs/tasks/audio-transit.md
  - packages/audio/src/transit/**
  - packages/audio/src/index.ts      # additive re-exports strictly between ./system-space/ and ./weather/
depends_on: []
critical_path: false
size: M
design:
  - 13-fast-travel.md
  - 25-audio.md
  - 30-accessibility.md
---

## Goal

Add procedural Web Audio synthesis (`AudioWorkletProcessor` `'arcward-transit'`) in
`@arcward/audio` for Wave M4-A compressed maglev transit (`?flags=transit`), keeping
default Explore idle cost strictly zero (`0` allocations in `process()`, `0` nodes when
dormant).

## Contract (`packages/audio/src/transit/**`, exported via `@arcward/audio`)

- Constants & types (`packages/audio/src/transit/types.ts`):
  - `AUDIO_TRANSIT_FLAG = 'transit'`
  - `BUDGET_TRANSIT_AUDIO_BLOCK_MS = 0.25`
  - `TRANSIT_AUDIO_CUE_EVENT = 'arcward:audio-transit-cue'`
  - `TRANSIT_CUE_KINDS = ['departure-chime', 'arrival-chime', 'tunnel-entry', 'rim-express', 'station-beacon']`
  - `TRANSIT_STATION_AUDIO_KINDS = ['surface-halt', 'undercroft-vault', 'rim-wall-terminal']`
  - `TransitAudioParams`, `TransitAudioCueEvent`, `TransitSnapshotAudioInput`, `emptyTransitAudioParams`, `DEFAULT_TRANSIT_AUDIO_PARAMS`, `sanitizeTransitAudioParams`, `mergeTransitAudioParams`, `transitParamsFromSnapshot`, `formatTransitCue`.
- Zero-allocation procedural voice (`packages/audio/src/transit/voice.ts`):
  - `TransitVoice`: speed-proportional maglev traction harmonics, viaduct crosswind slipstream, pre-allocated tunnel echo delay + low-pass muffling, `8`-slot SoA polyphonic bell/cue pool (`departure-chime`, `arrival-chime`, `tunnel-entry`, `rim-express`, `station-beacon`), exact `0` vacuum silence (`airDensity <= 0.005`), and stereo-to-mono collapse (`render(left, right, frames, params)`).
- Main-thread lazy handle (`packages/audio/src/transit/start.ts`):
  - `startTransitAudio(ctx, opts)` with dormant `active: false` (`0` AudioWorklet nodes until `setActive(true)`, active snapshot, or trigger), reversible `setActive(false) -> setActive(true)` gain restore, `setParams()`, `applySnapshot()`, `triggerCue()`, `stats()`, and `stop()` (`safeTeardownWorklet`, never closes caller `AudioContext`).

## Budgets & Checks

- `BUDGET_TRANSIT_AUDIO_BLOCK_MS = 0.25` ms real CPU per 128-frame `TransitVoice.render()` call via `@arcward/perfkit` `measureBudget` (`<= 10x` Rule-9 CI ceiling `2.5` ms).
- Zero heap allocations inside `process()` / `render()`, zero `Math.random()`, zero `packages/core` edits, zero raw `performance.now()` in `*.test.ts`.
