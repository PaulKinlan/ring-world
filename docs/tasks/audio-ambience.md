---
id: audio-ambience
title: "Procedural wind, shelter attenuation, and water proximity ambience"
milestone: M2
wave: 8
package: packages/audio
owns:
  - packages/audio/src/ambience/**
  - packages/audio/src/index.ts        # additive re-exports only
  - packages/audio/workbench/**        # ambience controls alongside wind skeleton
depends_on: [audio-skeleton, app-shell]
critical_path: false
size: S
design:
  - 14-threads-and-workers.md
  - 23-weather-atmosphere-water.md
  - 25-audio.md
  - 30-accessibility.md
  - 31-onboarding.md
---

## Goal

Expand `@arcward/audio` beyond the single-filter `audio-skeleton` placeholder into a
zero-allocation procedural ambience bed running inside an `AudioWorklet` behind
`?flags=audio-ambience`: multi-band wind shaped by altitude, thin-air density fade,
player/glide speed, and deterministic per-ring seed; smooth shelter and submersion
low-pass muffling; and stereo-panned water-proximity synthesis transitioning smoothly
from gentle shore lapping to rushing flow. Per `docs/design/25-audio.md`, shadow edges
remain eerie and completely silent (do not synthesize a shadow-wall pressure rush). This
follows the recommended provisional defaults of open choices **A2(a)** (in-worklet
constant-power stereo panning with mono downmix) and **A3** (synthesized ambience beds,
no recorded downloads).

## Consumes

- Existing `packages/audio/src/wind-params.ts` helpers: `Motion`, `MotionViews`,
  `emptyMotion`, `readMotion`, `FIXED_STRENGTH`, `HEIGHT_FULL_M`, `SPEED_FULL_MPS`.
- Existing `packages/audio/src/start.ts` conventions (`AUDIO_FLAG`, `UNDERRUN_POLL_MS`,
  `AudioContext.playbackStats` polling).
- `@arcward/core`: `SEQ_INDEX`, `VIEW_SNAPSHOT_BYTES` (no contract change required).
- `@arcward/transport`: `SnapshotReader`, `SnapshotWriter` (or a lock-free `Int32Array` /
  `Float32Array` seqlock matching `SEQ_INDEX` for the local ambience parameter block).
- `@arcward/obs`: `obs` for `audio.underruns`, `audio.underrun`, `audio.ambience.start`,
  `audio.ambience.stop`, and processor error reporting.
- Existing layer-5 boundary (`packages/audio/AGENTS.md`): `@arcward/audio` depends only on
  `@arcward/core`, `@arcward/transport`, and `@arcward/obs` (plus `@arcward/testkit` for
  tests). Environmental scalars (`shelter`, `waterProximity`, `waterFlow`, `waterPan`,
  `airDensity`, `airThicknessM`, `submerged`) are pushed into the handle by the caller
  (the workbench or `apps/web/src/flags/audio-ambience.ts`).

## Produces

Additive exports from `packages/audio/src/index.ts` backed by `packages/audio/src/ambience/**`
(keeping the existing `startAudio`, `AUDIO_FLAG`, and `wind-params` API untouched):

- `AUDIO_AMBIENCE_FLAG = 'audio-ambience'`.
- `AmbienceParams` (`shelter`, `waterProximity`, `waterFlow`, `waterPan`, `airDensity`,
  `airThicknessM`, `submerged`, `windGain`, `waterGain`, `mono`, all finite-clamped; NaN
  mapped to safe defaults so bad inputs cannot poison filter state) and
  `DEFAULT_AMBIENCE_PARAMS`, `emptyAmbienceParams()`, `sanitizeAmbienceParams(input, out)`.
- Pure synthesis mapping module (`packages/audio/src/ambience/params.ts`):
  - `airDensityScale(airDensity: number, heightM: number, airThicknessM: number): number`
    returning `0` for vacuum rings (`airDensity <= 0` or `airThicknessM <= 0`) and tapering
    smoothly to `0` at/above `airThicknessM` (thin air at height is quieter).
  - `computeAmbienceTargets(heightM: number, speedMps: number, params: Readonly<AmbienceParams>, out: AmbienceTargets): void`
    (zero-allocation fill of per-layer gains, TPT SVF cutoff frequencies, whistle resonance,
    shore/flow blend, and constant-power stereo pan gains `(waterGainL, waterGainR)` that
    collapse cleanly to equal amplitude when `params.mono` is `true`).
  - `ringSeedToAudioSeed(seed: bigint | number): number` deriving subtle per-ring gust
    periods and spectral offsets without allocations in `process()`.
- Lock-free shared-memory ambience parameter block (`packages/audio/src/ambience/shared.ts`):
  - `AMBIENCE_SNAPSHOT_BYTES`, `createAmbienceBuffer()`, `writeAmbienceParams(views, params)`,
    and closure-free `readAmbienceParams(views, out, maxTries?)` for cross-origin-isolated
    sessions, paired with a `postMessage` fallback when `SharedArrayBuffer` is unavailable.
- Pure DSP engine (`packages/audio/src/ambience/voice.ts`):
  - `AmbienceVoice` (plain TypeScript with zero Web Audio globals so it runs identically in
    Node unit/bench tests and the `AudioWorklet`): decorrelated stereo xorshift32 noise,
    two-band wind (low body + gusting upper air/whistle driven by speed and ring seed),
    shelter and underwater TPT state-variable low-pass attenuation, dual-band water bed
    (irregular shore-lap envelope blended continuously into rushing-flow body with
    constant-power stereo pan / mono collapse), smooth exponential per-sample/per-block
    slewing, and soft output clamping so output stays strictly finite in `[-1, 1]`.
  - Rule: nothing reachable from `AmbienceVoice.render(...)` or the worklet's `process(...)`
    allocates objects, closures, or typed arrays.
- `AudioWorkletProcessor` entrypoint (`packages/audio/src/ambience/worklet.ts`, registered as
  `'arcward-ambience'`, loaded via Vite `?worker&url`) and private message types
  (`packages/audio/src/ambience/protocol.ts`).
- Main-thread starter (`packages/audio/src/ambience/start.ts`):
  - `startAmbienceAudio(ctx: BaseAudioContext, view: SharedArrayBuffer | null, opts?: StartAmbienceOptions): AmbienceAudioHandle`
    exposing `ready`, `output`, `underruns`, `setVolume(v)`, `setParams(patch)`,
    `setWindOverride(strength)`, `stats()`, and `stop()`.
- Flag integration module `apps/web/src/flags/audio-ambience.ts` (owned by this task per
  `docs/tasks/README.md`) activating `startAmbienceAudio` only when `?flags=audio-ambience`
  is set and only after the first user gesture (`docs/design/31-onboarding.md`), with
  controls added in `packages/audio/workbench/` for height, speed, air density, shelter,
  water proximity/flow/pan, submersion, mono downmix, and separate wind/water gains.

## Steps

1. Write unit tests first (`packages/audio/src/ambience/params.test.ts` and
   `packages/audio/src/ambience/voice.test.ts`) covering:
   - NaN/Infinity clamping, `airDensityScale` reaching exact `0` in vacuum and above
     `airThicknessM`, monotonic wind level with height/speed inside the lower slab.
   - `shelter` (`0 -> 1`) monotonically decreasing wind RMS and high-frequency energy
     (spectral brightness ratio).
   - `submerged` (`0 -> 1`) muffling output cutoff strongly toward the underwater band.
   - `waterProximity` (`0 -> 1`) raising water RMS from exact silence at `0`; `waterFlow`
     (`0 -> 1`) raising mean brightness and reducing wave-lap amplitude variance; `waterPan`
     steering L/R energy with constant power and collapsing to matching L/R power when
     `mono` is `true`.
   - Determinism for identical ring seeds, distinct gust modulation across different seeds,
     bounded finite output over step transitions (no clicks/NaNs), seqlock round-trip and
     torn-read retry in `shared.ts`, and silent stability on `readMotion` / empty inputs.
2. Implement `params.ts`, `shared.ts`, and `voice.ts` in `packages/audio/src/ambience/`.
3. Implement `protocol.ts`, `worklet.ts`, and `start.ts`, plus additive re-exports in
   `packages/audio/src/index.ts`.
4. Add browser Web Audio integration test (`packages/audio/src/ambience/start.browser.test.ts`)
   exercising `OfflineAudioContext` / `AudioWorkletNode` with both `SharedArrayBuffer` (when
   isolated) and `postMessage` fallback (`view = null`), reporting non-zero finite audio,
   vacuum silence, clean `stats()`, and `stop()`, plus an ambience-specific soak file
   (`packages/audio/src/ambience/ambience.soak.browser.ts`, auto-discovered by
   `packages/audio/vitest.soak.config.ts`'s `src/**/*.soak.browser.ts` glob) driving
   `startAmbienceAudio` with live 60 Hz snapshot and ambience-parameter writes.
5. Add ambience sliders to `packages/audio/workbench/` and wire the gated flag hook in
   `apps/web/src/flags/audio-ambience.ts` (keeping default page audio completely unchanged
   when `?flags=audio-ambience` is absent).
6. Run `pnpm --filter @arcward/audio test`, measure `AmbienceVoice.render` CPU time per
   128-frame quantum at 48 kHz (budget: `< 0.15 ms` per 2.67 ms quantum; test guard at 10×
   per `AGENTS.md` rule 9), run a short headless soak of `startAmbienceAudio` via
   `VITE_SOAK_S=10 pnpm --filter @arcward/audio soak` (running both
   `wind.soak.browser.ts` and `ambience/ambience.soak.browser.ts`), run `pnpm check`,
   and record measurements in `docs/log/YYYY-MM-DD-audio-ambience.md`.

## Definition of done

- `packages/audio/src/ambience/*.test.ts`, `start.browser.test.ts`, and
  `ambience.soak.browser.ts` (`startAmbienceAudio` zero-underrun soak) pass with zero
  underruns during the browser soak check and zero NaN/non-finite samples across abrupt
  parameter sweeps.
- Zero heap allocations inside `AmbienceVoice.render` and `worklet.ts`'s `process` path
  (verified by code review and closure-free seqlock reads).
- `AmbienceVoice.render` 128-frame render quantum (48 kHz stereo, 2.67 ms deadline) meets
  `< 0.15 ms` median CPU time, recorded in the session log.
- Vacuum rings (`airDensity === 0`) and altitudes `>= airThicknessM` attenuate ambience
  smoothly to silence; shadow-edge crossings trigger no added audio.
- Accessibility controls work in both DSP and handle API: `mono` downmix matches L/R
  water/wind panning power, and separate `windGain`, `waterGain`, and master volume trims
  scale cleanly to `0`.
- Existing `startAudio` / `?flags=audio` skeleton contract and tests remain unchanged and
  green.
- Switched on behind `?flags=audio-ambience` via `apps/web/src/flags/audio-ambience.ts`,
  started strictly on the first user gesture, and verified with `pnpm check`.
- Zero edits to `packages/core` or `pnpm-lock.yaml`.

## Out of scope

- Music and generative harmonic discovery stings (open choice **A1**, follow-up task).
- HRTF binaural panning (open choice **A2** future upgrade over the in-worklet panner).
- Distance-delayed spot sources (thunder, waterfalls, ruin machinery), ray-cast occlusion,
  and architectural convolution/FDN reverb spaces (canyon slapback, caves, builder halls).
- Rain droplet grains, player footsteps/tool impacts by ground material, and procedural
  creature calls (separate M2/M3 audio tasks).
- Shadow-wall pressure-front rush (explicitly excluded to stay faithful to
  `docs/design/25-audio.md`; would require a design change by Paul).
- Accessibility caption overlay and directional indicators (UI task consuming sound
  events from `25-audio.md` / `30-accessibility.md`).
