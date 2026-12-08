---
id: audio-soundscape
title: "Rim-wall shear, cave acoustics, shadow-edge stillness, and directional captions (#178)"
milestone: M2
wave: 12
package: packages/audio
owns:
  - packages/audio/src/soundscape/**
  - packages/audio/src/index.ts               # additive re-exports only
  - packages/audio/workbench/**               # soundscape controls alongside wind and ambience
  - packages/ui/src/panels/audio-captions/**  # WCAG 2.2 AA directional sound caption overlay
  - packages/ui/src/index.ts                  # additive re-exports only (caption event constant)
  - apps/web/src/flags/audio-soundscape.ts
  - apps/web/src/flags/audio-soundscape.test.ts
  - apps/web/src/flags/audio-soundscape.browser.test.ts
depends_on: [audio-ambience, light, app-shell]
critical_path: false
size: M
design:
  - 02-star-and-day-night.md
  - 14-threads-and-workers.md
  - 23-weather-atmosphere-water.md
  - 25-audio.md
  - 30-accessibility.md
  - 31-onboarding.md
---

## Goal

Extend `@arcward/audio` additively beyond `audio-ambience` (leaving `audio-skeleton` and
`audio-ambience` untouched) to give the ringworld's macro-scale geography and subterranean
spaces a distinct, zero-allocation procedural soundscape behind `?flags=audio-soundscape`,
paired with WCAG 2.2 AA directional sound captions (`docs/design/30-accessibility.md`).
Near either rim wall (`±RingSpec.widthM / 2`), atmospheric containment produces low-frequency
wall shear panned toward the wall; at high altitude below the air lid, heavy ground wind gives
way to sparse thin-air hiss before falling silent in vacuum; inside caves and enclosed spaces,
a pre-allocated zero-allocation feedback delay network (FDN) reverb and procedural water-drip
grain pool turn sound damp and reverberant; and across shadow-plate penumbrae, **honoring
`docs/design/25-audio.md`'s rule that huge things are silent**, the shadow edge produces zero
synthesized wind roar and instead gently quiets daytime warmth into nocturnal stillness.
Zero `@arcward/core` changes, zero recorded audio downloads, and zero manual secrets are
required.

## Consumes

- `@arcward/audio` (`audio-ambience`, `audio-skeleton`):
  - `AmbienceParams`, `DEFAULT_AMBIENCE_PARAMS`, `DEFAULT_AIR_THICKNESS_M`,
    `airDensityScale`, `computeAmbienceTargets`, `ringSeedToAudioSeed`, `AmbienceVoice`,
    `UNDERRUN_POLL_MS`, `FIXED_STRENGTH`, `emptyMotion`, `readMotion`, `windStrength`.
- `@arcward/core` (read-only, no contract edits):
  - `RingSpec` (`widthM`, `rimWallHeightM`, `gravityG`, `circumferenceM`, `atmosphere.density`,
    `oceanFraction`, `light`, `seed`), `RingPos`, `deltaPosS`, `TILE_BASE_M`, `SEQ_INDEX`,
    `VIEW_SNAPSHOT_BYTES`, `LightSample`.
- `@arcward/light` (used in `apps/web/src/flags/audio-soundscape.ts`, NOT inside
  `@arcward/audio`, preserving Layer 5 package boundaries):
  - `lightAt(spec, pos, timeS)` / `lightAtInto` to read `sunVisible` and `skyLight` at the
    player's pose for shadow-edge stillness modulation.
- `@arcward/transport`:
  - `SnapshotReader`, `createSnapshotBuffer` for lock-free seqlock parameter transport into
    the `AudioWorklet` (with automatic `postMessage` fallback when not cross-origin isolated).
- `@arcward/obs`:
  - `obs.count`, `obs.event`, `obs.error` for `audio.underruns`, `audio.underrun`,
    `audio.soundscape.start`, `audio.soundscape.stop`, and processor error reporting.
- `apps/web`:
  - `App` (`app.spec`, `app.readLiveView()`), `FeatureFlag` (`apps/web/src/skeleton/flags.ts`),
    and `computeSlabThicknessM` (`apps/web/src/flags/audio-ambience.ts`).
- `@arcward/ui`:
  - Panel contract (`Panel`, `PanelContext`, `PanelInstance`, `discoverPanels`) and
    `scrimAlphaForLuminance` / adaptive scrim CSS tokens (`ui-adaptive-scrim`) for the
    WCAG 2.2 AA caption overlay.
- Layer discipline (`packages/audio/AGENTS.md`):
  - `@arcward/audio` remains Layer 5 and depends ONLY on `@arcward/core`,
    `@arcward/transport`, and `@arcward/obs` (plus `@arcward/testkit` in tests). All
    world-space proximity, `lightAt`, and enclosure scalars are computed in the caller
    (`apps/web/src/flags/audio-soundscape.ts` or `packages/audio/workbench/`) and streamed
    into the soundscape handle.

## Produces

Recommended 2-PR split so DSP and UI/flag integration land cleanly and independently:

### PR 1/2 — `@arcward/audio` soundscape DSP, worklet, and cue model (`packages/audio`)

Additive exports from `packages/audio/src/index.ts` backed by `packages/audio/src/soundscape/**`:

- `AUDIO_SOUNDSCAPE_FLAG = 'audio-soundscape'`.
- Parameter model (`packages/audio/src/soundscape/params.ts`):
  - `SoundscapeParams` extending `AmbienceParams` with finite-clamped macro-space fields:
    - `rimProximity`: `[0, 1]` (`0` mid-ring, `1` directly against a rim wall at `±widthM / 2`).
    - `rimPan`: `[-1, 1]` (stereo direction toward the nearest rim wall in listener frame).
    - `highAltitude`: `[0, 1]` (upper-slab thin-air factor approaching `airThicknessM`).
    - `enclosure`: `[0, 1]` (cave / overhang / buried chamber acoustic enclosure).
    - `caveDepth`: `[0, 1]` (deep-chamber RT60 & low-end resonance scaling).
    - `dripActivity`: `[0, 1]` (subterranean moisture / water-drip rate scalar).
    - `daylight`: `[0, 1]` (from `lightAt`: drives gentle nocturnal stillness across shadow
      edges — never synthesizes a shadow-wall roar).
    - Independent accessibility trims: `rimGain` (`[0, 2]`), `caveGain` (`[0, 2]`), plus
      inherited `windGain`, `waterGain`, and `mono`.
  - `DEFAULT_SOUNDSCAPE_PARAMS`, `emptySoundscapeParams()`,
    `sanitizeSoundscapeParams(input, out)`, `mergeSoundscapeParams(target, patch)`,
    `computeSoundscapeTargets(heightM, speedMps, params, out, windStrengthOverride?)`.
- Lock-free seqlock buffer (`packages/audio/src/soundscape/shared.ts`):
  - `SOUNDSCAPE_SNAPSHOT_BYTES` (cache-line aligned, `>= 96` bytes),
    `createSoundscapeBuffer()`, `soundscapeViews(buffer)`,
    `writeSoundscapeParams(views, params)`, `readSoundscapeParams(views, out, maxTries?)`,
    `readSoundscapeSeq(views)` (following the signed int32 wraparound & ARM64 `Atomics.add` /
    `Atomics.or` release-acquire discipline verified in `packages/audio/src/seqlock.test.ts`).
- Pre-allocated zero-allocation cave reverb (`packages/audio/src/soundscape/reverb.ts`):
  - `CaveReverb`: 4-channel Hadamard FDN with mutually prime delay lines scaled to
    `sampleRate` (allocated once in the constructor; fixed maximum delay cap `<= 80 ms` per
    line so memory stays `< 64 KB` per voice), one-pole per-line damping filter, denormal
    flushing, smooth RT60 (`0.35 s .. 2.4 s`) and wet/dry crossfade, strictly zero heap
    allocations in `processSample` / `processBlock`.
- Pure DSP engine (`packages/audio/src/soundscape/voice.ts`):
  - `SoundscapeVoice` (plain TypeScript, zero Web Audio globals):
    - Composes `AmbienceVoice` (or shares its stereo wind/water base with shadow-hush
      daytime warmth modulation) with:
      1. **Rim-wall shear bed:** low-frequency (`55–180 Hz`) dual-SVF resonant air-shear
         layer with slow pressure-lobe LFO, constant-power stereo pan via `rimPan` (collapsed
         in `mono`), scaled by `airDensityScale` so vacuum rings stay silent.
      2. **High-altitude thin-air hiss:** narrow-band (`1.8–4.8 kHz`) sparse air whistle
         active in the upper slab (`highAltitude > 0`) that fades to exact `0` at/above
         `airThicknessM` and on vacuum rings.
      3. **Cave acoustics & water-drip grain pool:** feeds dampened enclosure mix into
         `CaveReverb` and runs a fixed 4-slot pre-allocated procedural drip voice pool
         (xorshift32 Poisson-like interval trigger, exponentially decaying pitched sine +
         resonant bubble pitch-chirp `650–2600 Hz`, constant-power stereo panned, active only
         when `enclosure > 0.25 && dripActivity > 0.05 && airDensity > 0 && submerged < 0.5`).
      4. **Shadow-edge stillness:** `daylight` smoothly relaxes high-frequency daytime air
         presence by `-3 dB` to `-6 dB` during eclipse/night without adding any transient
         or roaring sound at the shadow boundary (`25-audio.md`).
    - Strict finite/bounds guards on `sampleRate` and `n`, soft-limiting output to `[-1, 1]`,
      and zero allocations inside `render(...)`.
- Semantic directional cue evaluator (`packages/audio/src/soundscape/cues.ts`):
  - `SoundscapeCueKind = 'rim-shear' | 'high-altitude-air' | 'cave-reverb' | 'cave-drips' | 'shadow-hush' | 'water-rush'`.
  - `SoundscapeCueEvent { kind, label, direction: 'left' | 'center' | 'right', pan: number, intensity: number, tsMs: number }`.
  - `createSoundscapeCueTracker()` + `evaluateSoundscapeCues(tracker, params, nowMs)`: pure,
    hysteresis-debounced (`>= 2.5 s` per-kind cooldown, enter/exit thresholds separated to
    prevent chatter) cue stream for accessible captions, usable with or without live audio.
- `AudioWorkletProcessor` (`packages/audio/src/soundscape/worklet.ts`, registered as
  `'arcward-soundscape'`, loaded via Vite `?worker&url`), `protocol.ts`, and main-thread
  handle (`packages/audio/src/soundscape/start.ts`):
  - `startSoundscapeAudio(ctx, view, opts?): SoundscapeAudioHandle` with idempotent error
    and `stop()` teardown (matching `#820` `teardown(sendStop)`), `setVolume`, `setParams`,
    `setWindOverride`, `stats()`, and `stop()`.
- Interactive controls in `packages/audio/workbench/` for rim proximity/pan, altitude hiss,
  enclosure, cave depth, drip activity, daylight hush, mono, and gain trims.

### PR 2/2 — Accessible directional caption panel & `?flags=audio-soundscape` (`packages/ui`, `apps/web`)

- `packages/ui/src/panels/audio-captions/` (`panel.ts`, `captions.test.ts`,
  `captions.browser.test.ts`) + additive re-export of `AUDIO_SOUNDSCAPE_CUE_EVENT` in
  `packages/ui/src/index.ts` (zero edits to `packages/ui/src/mount.ts` or `types.ts`):
  - Auto-discovered via `discoverPanels()` (`import.meta.glob('./panels/*/panel.ts')`),
    staying completely dormant (`hidden`, zero DOM updates) unless `?flags=audio-soundscape`
    activates it via `AUDIO_SOUNDSCAPE_CUE_EVENT` (matching `SCENE_LUMINANCE_EVENT` in
    `packages/ui/src/scrim.ts`).
  - Lightweight HUD overlay rendering active `SoundscapeCueEvent` pills (`role="status"`,
    `aria-live="polite"`, `aria-atomic="false"`), left/center/right directional chevrons,
    WCAG 2.2 AA contrast (`>= 4.5:1`) using adaptive scrim tokens, `prefers-reduced-motion`
    compliance, user enable/disable toggle (persisted cleanly in local UI state), max 2
    simultaneous lines with 3.5 s auto-fade so the viewport stays uncluttered (`00-vision.md`
    / `30-accessibility.md`).
- `apps/web/src/flags/audio-soundscape.ts` (+ `.test.ts` + `.browser.test.ts`):
  - Activated strictly behind `?flags=audio-soundscape`; starts `AudioContext` strictly on
    the first user gesture (`31-onboarding.md`); computes `rimProximity`/`rimPan` from
    `RingSpec.widthM` and `live.pos.u`, `highAltitude` from `live.pos.h / airThicknessM`,
    `daylight` from `@arcward/light`'s `lightAt`, `enclosure`/`caveDepth`/`dripActivity`
    from terrain/underground height delta (clamped cleanly when surface queries are absent),
    and feeds `evaluateSoundscapeCues` into the `audio-captions` panel even when audio is
    muted so deaf/hard-of-hearing players receive full directional cues.

## Steps

1. **PR 1/2 — Unit tests first (`packages/audio/src/soundscape/*.test.ts`):**
   - `params.test.ts`: finite/NaN/Infinity sanitization, rim-wall proximity & pan mapping,
     upper-slab `highAltitude` taper to exact `0` at/above `airThicknessM` and in vacuum,
     `daylight` shadow-hush attenuation (verifying zero added energy across `daylight` step
     transitions from `1 -> 0`), and seqlock wraparound / torn-read safety.
   - `reverb.test.ts`: impulse response decay stability (no blow-up, finite tail, monotonic
     RT60 growth with `caveDepth`), denormal flushing to exact `0`, and `mono` collapse.
   - `voice.test.ts`:
     - Rim-wall proximity raises low-frequency (`55–180 Hz`) energy and steers stereo L/R
       power by `rimPan`, collapsing to equal L/R power in `mono`.
     - High-altitude hiss rises in upper slab (`0.65 * airThicknessM`) and drops to exact
       `0` at `>= airThicknessM` or `airDensity === 0`.
     - Cave enclosure increases reverberant tail energy and triggers deterministic, bounded
       water-drip transients when `enclosure > 0.25 && dripActivity > 0.05`.
     - Shadow-edge transitions (`daylight: 1 -> 0`) strictly reduce or maintain RMS (never
       spike above daytime baseline — enforces `docs/design/25-audio.md`).
     - Guards invalid `sampleRate` (`Infinity`, `NaN`, `<= 0`) and invalid/oversized `n`.
     - CPU micro-benchmark for 128-frame stereo render quantum at 48 kHz (budget `< 0.25 ms`,
       test guard at `10x` per `AGENTS.md` rule 9).
   - `cues.test.ts`: hysteresis enter/exit thresholds, per-kind cooldown throttling,
     directional label mapping (`left` / `center` / `right`), and zero chatter under jitter.
   - `start.test.ts`: mock `BaseAudioContext` + `AudioWorkletNode` teardown on
     `onprocessorerror`, `node.connect` throwing, and `addModule` rejection.
2. **PR 1/2 — Implement `packages/audio/src/soundscape/**`:**
   - Implement `params.ts`, `shared.ts`, `reverb.ts`, `voice.ts`, `cues.ts`, `protocol.ts`,
     `worklet.ts`, and `start.ts`; add additive exports to `packages/audio/src/index.ts`;
     add workbench sliders in `packages/audio/workbench/`.
3. **PR 1/2 — Browser AudioWorklet & soak verification:**
   - Add `packages/audio/src/soundscape/start.browser.test.ts` (testing both
     `SharedArrayBuffer` and `postMessage` fallback, live parameter sweeps, vacuum silence,
     and clean `stats()`/`stop()`) and `packages/audio/src/soundscape/soundscape.soak.browser.ts`
     (auto-discovered by `vitest.soak.config.ts`).
   - Run `pnpm --filter @arcward/audio test` (`node` + `chromium-isolated`),
     `VITE_SOAK_S=10 pnpm --filter @arcward/audio soak`, and `pnpm check`.
4. **PR 2/2 — Directional audio captions panel & flag hook (`packages/ui`, `apps/web`):**
   - Implement `packages/ui/src/panels/audio-captions/` with unit + browser accessibility
     tests verifying WCAG 2.2 AA contrast (`>= 4.5:1`), `role="status"` / `aria-live="polite"`,
     `prefers-reduced-motion`, directional indicators, and `< 0.2 ms` DOM update cost.
   - Implement `apps/web/src/flags/audio-soundscape.ts` with unit tests (`audio-soundscape.test.ts`)
     covering pure rim-wall proximity/pan math, `lightAt` shadow-edge stillness, cave
     enclosure heuristics, and gesture-gated lifecycle cleanup, plus browser smoke test
     (`audio-soundscape.browser.test.ts`) checking `?flags=audio-soundscape`.
   - Verify on Cloudflare preview URL with `?flags=audio-soundscape` across rim wall,
     high altitude, shadow edge, and cave/underground viewpoints; record all measurements in
     the session log.

## Definition of done

- All Node and Chromium browser tests in `packages/audio/src/soundscape/**`,
  `packages/ui/src/panels/audio-captions/**`, and `apps/web/src/flags/audio-soundscape*.test.ts`
  pass cleanly, and `VITE_SOAK_S=10 pnpm --filter @arcward/audio soak` passes with `0`
  underruns and `0` failed snapshot reads.
- Zero heap allocations inside `SoundscapeVoice.render`, `CaveReverb.processBlock`, and
  `soundscape/worklet.ts`'s `process()` path (all FDN delay buffers and drip voice slots
  pre-allocated in constructors).
- **Performance budgets (recorded in session log):**
  - `SoundscapeVoice.render` 128-frame stereo quantum at 48 kHz (2.67 ms deadline):
    `< 0.25 ms` median CPU time (Node test guard at `10x` = `2.5 ms` per `AGENTS.md` rule 9).
  - `CaveReverb` memory footprint: `< 64 KB` per voice instance.
  - `audio-captions` panel update cost: `< 0.2 ms` per update, zero layout shift (`CLS = 0`).
- **Design & physics fidelity:**
  - Shadow-edge crossings (`lightAt` penumbra / night transitions) emit zero synthesized
    roar and gently quiet daytime warmth (`docs/design/25-audio.md`).
  - Vacuum rings (`atmosphere.density <= 0`) and altitudes `>= airThicknessM` attenuate all
    airborne soundscape layers cleanly to exact `0`.
  - Rim-wall shear rises smoothly near `±RingSpec.widthM / 2` and pans toward the wall.
- **Accessibility (`docs/design/30-accessibility.md`):**
  - `mono` downmix matches L/R energy across rim shear, water, reverb, and drips;
    independent `windGain`, `waterGain`, `rimGain`, `caveGain`, and master volume trims
    scale cleanly to `0`.
  - Directional captions meet WCAG 2.2 AA contrast (`>= 4.5:1`), use polite ARIA live
    regions, honor `prefers-reduced-motion`, and remain functional when audio is muted.
- Existing `audio-skeleton` (`?flags=audio`) and `audio-ambience` (`?flags=audio-ambience`)
  behavior and tests remain completely unchanged and green.
- Switched on behind `?flags=audio-soundscape` via `apps/web/src/flags/audio-soundscape.ts`,
  started strictly on the first user gesture, verified on the preview URL, and passes full
  `pnpm check`.
- Zero edits to `packages/core` or `pnpm-lock.yaml`, and zero recorded audio asset
  downloads.

## Out of scope

- **Audible shadow-wall pressure-front / thermal-gust roar:** Explicitly excluded to honor
  `docs/design/25-audio.md` (*"the shadow edge sweeping over the land makes no sound at all,
  and that is eerie in the right way"*). Adding an audible shadow-edge gust requires a
  written design decision from Paul superseding `25-audio.md`.
- **Music and generative harmonic discovery stings:** Open choice **A1** (separate task).
- **HRTF binaural spatialization:** Open choice **A2** future upgrade over constant-power
  in-worklet panning.
- **Multi-bounce GPU/CPU ray-traced acoustic occlusion and true impulse-response
  convolution:** Future M3 audio upgrade once full volumetric cave mesh queries expose
  per-ray bounce distances.
- **Craft engine acoustics, footsteps by ground material, rain droplet grains, thunder
  propagation delay, and procedural creature calls:** Separate M2/M3 audio tasks.
- **Any `@arcward/core` `ViewSnapshot` layout changes:** Reuses existing `RingSpec`,
  `ViewSnapshot`, and `lightAt` with no shared contract churn.
