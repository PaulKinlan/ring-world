---
id: audio-system-space
title: "Procedural AudioWorklet system-space cabin, launch, entry plasma & Builders' Gate acoustics (?flags=system-space)"
milestone: M6
wave: 24
package: packages/audio
owns:
  - docs/tasks/audio-system-space.md
  - packages/audio/src/system-space/**
depends_on: [audio-skeleton]
critical_path: false
size: M
design:
  - 25-audio.md
  - 29-leaving-the-ring.md
  - 30-accessibility.md
---

## Goal

Implement Wave M6-A/B ("Beyond the Ring") procedural AudioWorklet soundscapes inside `@arcward/audio` (`packages/audio/src/system-space/**`, `?flags=system-space`):

- Interior spacecraft cabin pressurization airflow and hull resonance hum (strictly `0` exterior sound in unpressurized vacuum).
- Magnetic rim-port launch rail acceleration thrum climbing in frequency across spin-velocity departure.
- Assisted return-entry atmospheric plasma onset coupled to local atmospheric density (`0` above atmosphere in vacuum).
- Builders' Gate inter-ring harmonic jump chord seeded deterministically per `RingSpec` (`ringPaletteFromSeed`) plus one-shot rim launch, plasma onset, and docking airlock seal triggers.
- Hysteresis-debounced directional accessibility caption events (`AUDIO_SYSTEM_SPACE_CUE_EVENT`) evaluated independently of gain trim, plus `mono` stereo collapse.
- Zero per-block allocations inside `process()`, lazy user-gesture unlock and idle zero-node gate (`0` `GainNode`/`AudioWorkletNode` when dormant or depressurized in vacuum), and non-destructive `dispose()` that preserves the caller's `AudioContext`.

## Budgets

- Idle / dormant: `0` Web Audio nodes, `0` allocations.
- `SystemSpaceVoice.render(left, right, 128, params)`: `< 0.50 ms` per 128-frame stereo block (`< 5.0 ms` CI ceiling per Rule 9).

## Public API (exported via `packages/audio/src/index.ts`)

Alphabetically between `./stings/` and `./weather/`:

- `SYSTEM_SPACE_AUDIO_FLAG`, `SYSTEM_SPACE_EVENT_KINDS`, `emptySystemSpaceAudioParams`, `sanitizeSystemSpaceAudioParams`, `mergeSystemSpaceAudioParams`, `computeSystemSpaceMixTargets`, `isSystemSpaceAudioActive`, `systemSpaceParamsFromSnapshot`
- `SystemSpaceVoice`
- `AUDIO_SYSTEM_SPACE_CUE_EVENT`, `SYSTEM_SPACE_CUE_COOLDOWN_MS`, `createSystemSpaceCueTracker`, `evaluateSystemSpaceCues`, `formatSystemSpaceEventCue`
- `createSystemSpaceAudioController`, `type SystemSpaceAudioController`, `type CreateSystemSpaceAudioOptions`, `type SystemSpaceAudioFrame`, `type SystemSpaceAudioStats`
