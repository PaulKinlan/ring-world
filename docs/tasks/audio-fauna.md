---
id: audio-fauna
title: "Procedural wildlife calls, dawn/dusk ecology chorus, glider cries & directional accessibility cues (#1309)"
milestone: M3
wave: 18
package: packages/audio
owns:
  - docs/tasks/audio-fauna.md
  - packages/audio/src/fauna/**
  - packages/audio/src/index.ts               # additive re-exports only
depends_on: [audio-soundscape, worldgen-fauna, worldgen-ecology-grid]
critical_path: false
size: M
design:
  - 14-threads-and-workers.md
  - 25-audio.md
  - 30-accessibility.md
---

## Goal

Add zero-allocation procedural wildlife synthesis (`FaunaVoice`, `'arcward-fauna'`
`AudioWorkletProcessor`), lazy gesture-gated playback lifecycle (`createFaunaAudioController`),
and hysteresis-debounced directional accessibility caption cues (`evaluateFaunaCues`) to
`@arcward/audio` behind `?flags=fauna` (`FAUNA_AUDIO_FLAG`). Bird chirps, dawn/dusk
chorus swells, nocturnal/crepuscular insect stridulation, soaring glider cries, and nearby
herd lowing/rustle react smoothly to nearby ecology richness, fauna activity density, light
phase, atmospheric density (exact silence in vacuum), shelter muffling, and underwater
submersion, while keeping zero Web Audio nodes allocated when idle or locked.

## Consumes

- `@arcward/audio`:
  - `airDensityScale`, `DEFAULT_AIR_THICKNESS_M`, `ringSeedToAudioSeed` (`ambience/params.ts`)
  - `cueDirectionFromPan`, `SoundscapeCueDirection` (`soundscape/cues.ts`)
  - `clamp01`, `clampFinite`, `flushDenormal`, `safeSampleRate`, `TptSvf`, `TWO_PI`,
    `writeConstantPowerPan`, `XorShift32` (`soundscape/dsp.ts`)
  - `nextUnderrunDelta`, `safeTeardownWorklet` (`lifecycle.ts`)
  - `UNDERRUN_POLL_MS` (`start.ts`)
- `@arcward/obs`:
  - `obs.count`, `obs.event`, `obs.error`
- `@arcward/worldgen` (`worldgen-fauna` mirror in Stage 1 until merged):
  - `FaunaBodyPlan` (`'grazer' | 'glider' | 'shoaler' | 'burrower' | 'construct'`) and
    `ActivityCycle` (`'diurnal' | 'crepuscular' | 'nocturnal' | 'continuous'`) compatibility.

## Produces

Additive exports from `packages/audio/src/index.ts` backed by `packages/audio/src/fauna/**`:

- `FAUNA_AUDIO_FLAG = 'fauna'`, `FAUNA_PROCESSOR = 'arcward-fauna'`
- `FaunaAudioParams`, `FaunaActivityWeights`, `FaunaWorldAudioInput`,
  `DEFAULT_FAUNA_AUDIO_PARAMS`, `emptyFaunaAudioParams`, `sanitizeFaunaAudioParams`,
  `mergeFaunaAudioParams`, `isFaunaAudioActive`, `computeFaunaActivityWeights`,
  `faunaParamsFromWorldState`
- `AUDIO_FAUNA_CUE_EVENT`, `FAUNA_CUE_COOLDOWN_MS`, `FaunaCueKind`, `FaunaCueEvent`,
  `FaunaCueTracker`, `createFaunaCueTracker`, `evaluateFaunaCues`
- `FaunaCallKind`, `FaunaVoice` (zero-allocation stereo `render(left, right, frames, params)`)
- `CreateFaunaAudioControllerOptions`, `FaunaAudioController`, `FaunaAudioStats`,
  `createFaunaAudioController`

## Steps

1. Write failing unit and AudioWorklet tests (`fauna.test.ts`, `start.browser.test.ts`)
   covering vacuum/submersion silence, bird/insect/glider/herd activity, dawn/dusk chorus
   elevation, stereo panning + mono collapse, idle zero-node gate, caller `AudioContext`
   non-closing `dispose()`, hysteresis cue debouncing, and `measureBudget` DSP ceiling.
2. Implement `types.ts`, `cues.ts`, `voice.ts`, `protocol.ts`, `worklet.ts`, and `player.ts`
   inside `packages/audio/src/fauna/**`.
3. Wire additive exports in `packages/audio/src/index.ts` once upstream `audio` index edits
   clear.
4. Verify Biome, `tools/check`, `@arcward/audio` typecheck + Node + Chromium AudioWorklet
   tests, and `@arcward/web build`.

## Definition of done

- `pnpm --filter @arcward/audio typecheck` and `vitest run` (Node + Chromium) pass.
- `FaunaVoice.render` allocates zero objects/arrays and meets real CPU budget (`< 0.35 ms`
  per 128-sample block equivalent via `@arcward/perfkit` `measureBudget`, Rule 9 `10×` CI cap).
- Lazy controller allocates zero Web Audio nodes while idle or un-unlocked and never closes
  a caller-provided `AudioContext`.
- `node tools/check/src/cli.ts`, Biome check, and `@arcward/web build` pass with `0` edits to
  `packages/core` or `pnpm-lock.yaml`.

## Out of scope

- Game simulation steering & spatial herd ticks (`sim-fauna`).
- GPU mesh rendering (`render-fauna`) and `apps/web` integration flag wiring.
