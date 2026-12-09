---
id: audio-survival
title: "Procedural AudioWorklet visor breath, heartbeat, shelter warmth & suit pressurization cues (?flags=survival)"
milestone: M5
wave: 26
package: packages/audio
owns:
  - docs/tasks/audio-survival.md
  - packages/audio/src/survival/**
  - packages/audio/src/index.ts      # additive re-exports strictly between ./stings/ and ./system-space/ once unblocked (#1607)
depends_on:
  - audio-skeleton
critical_path: false
size: M
design:
  - 25-audio.md
  - 27-survival.md
  - 30-accessibility.md
  - 08-performance-and-observability.md
---

## Goal

Add procedural Web Audio synthesis (`AudioWorkletProcessor` `'arcward-survival'`) in
`@arcward/audio` for Wave M5-A/B survival telemetry (`?flags=survival`): helmet visor
breathing cadence shaped by stamina exertion, low-frequency lub-dub heartbeat under cold or
hypoxia stress, warm enclosed-shelter crackle/hum, suit pressurization / visor-seal cues,
and WCAG-friendly directional caption events (`onCue`).

Keeps default idle cost strictly zero (`0` AudioWorklet nodes until activated or triggered),
maintains exact `0` external atmospheric bleed in vacuum (`airDensity <= 0.005`) while
preserving bone-conducted internal suit/visor cues, supports mono downmix (`mono: true`), and
performs zero heap allocations inside `process()` / `render()`.

## Contract (`packages/audio/src/survival/**`, exported via `@arcward/audio`)

- Constants & sanitization (`packages/audio/src/survival/types.ts`):
  - `AUDIO_SURVIVAL_FLAG = 'survival'`
  - `BUDGET_SURVIVAL_AUDIO_BLOCK_MS = 0.25`
  - `SURVIVAL_CUE_KINDS = ['visor-seal', 'pressurize', 'depressurize', 'shelter-warmth', 'stamina-recover', 'hypothermia-chime']`
  - `SurvivalAudioParams`, `SurvivalAudioCueEvent`, `emptySurvivalAudioParams`, `sanitizeSurvivalAudioParams`, `mergeSurvivalAudioParams`, `formatSurvivalCue`.
- Zero-allocation procedural voice (`packages/audio/src/survival/voice.ts`):
  - `SurvivalVoice`: pre-allocated SoA pool (`8` polyphonic cue slots), dual-phase filtered visor respiration oscillator, physiological two-pulse lub-dub heartbeat generator, filtered enclosed-shelter hearth/warmth bed, exact `0` vacuum external bleed (`airDensity <= 0.005`), quantum-smoothed transitions, `mono` collapse, and bounds-clamped `render(left, right, frames, params)`.
- Main-thread lazy handle (`packages/audio/src/survival/start.ts`):
  - `startSurvivalAudio(ctx, opts)` with dormant `active !== true` gate (`0` nodes), `setActive()` preserving configured `targetVolume`, `setVolume()`, `setParams()`, `triggerCue(kind, pan, gain)`, `stats()`, `stop()` (`safeTeardownWorklet`).

## Budgets & Checks

- `BUDGET_SURVIVAL_AUDIO_BLOCK_MS = 0.25` ms real CPU per 128-frame `SurvivalVoice.render()` call via `@arcward/perfkit` `measureBudget` (`<= 2.5 ms` 10x Rule-9 CI ceiling).
- Zero heap allocations in `process()` / `render()`, zero `Math.random()`, zero `packages/core` edits, zero raw `performance.now()` in `*.test.ts`, and `OfflineAudioContext` AudioWorklet test.
