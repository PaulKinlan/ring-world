# 2026-12-09 — `#1099` PR 1/2 (`@arcward/audio` Procedural Craft Audio Synthesizer & Lazy Controller)

- **Tool / Model:** Antigravity (`gemini-4-neon-xhigh`, `@render-trees`)
- **Issue:** `Refs #1099`, `Refs #331` (M2 Craft progression, decision `2026-12-08-flying-craft-in-m2`)
- **Branch / PR:** `antigravity/feat-1099-craft-audio` (`PR #1136`)
- **Scope:** Strictly `packages/audio/src/craft/**` + additive re-exports in `packages/audio/src/index.ts`. Zero `packages/core`, `pnpm-lock.yaml`, `soundscape/`, `chimes/`, or `echo-stones/` edits. Strictly gated behind `?flags=craft` (OFF by default, zero Web Audio nodes when idle).

## What was implemented

1. **Pure contracts & `CraftTelemetry` adapter (`packages/audio/src/craft/types.ts`):**
   - `CRAFT_AUDIO_FLAG = CRAFT_FLAG` (`'craft'`), `CRAFT_PEAK_CEILING = 0.72`, `CRAFT_SLIPSTREAM_MIN_SPEED_MPS = 4`, `CRAFT_GROUND_WASH_MAX_ALT_M = 6`, tier speed scales (`CRAFT_FLYCYCLE_BOOST_MPS = 85`, `CRAFT_SHIP_BOOST_MPS = 900`, `CRAFT_SUIT_DASH_MPS = 24`).
   - `CraftAudioParams`, `CraftAudioFrame`, `DEFAULT_CRAFT_AUDIO_PARAMS`, `emptyCraftAudioParams`, `emptyCraftAudioFrame`, `isCraftAudioActive`, `sanitizeCraftAudioParams`, `mergeCraftAudioParams`, zero-alloc `craftAudioParamsFromTelemetry(telemetry, out, opts)` consuming `@arcward/core` `CraftTelemetry` directly, and `computeCraftSlipstreamFactor(speedMps, airDensity, tier)` returning exact `0` in vacuum (`airDensity <= 0`).
2. **Allocation-free procedural craft DSP voice (`packages/audio/src/craft/voice.ts`):**
   - `CraftAudioVoice`: zero heap allocations inside `render()` and `reset()`; safe inside an `AudioWorkletProcessor` or offline Node test render.
   - **Flycycle (`'flycycle'`):** detuned twin-rotor/turbine hum (`68–227 Hz` + resonant `3.01×` turbine bandpass) with ground-effect hover cushion / aerated water-skim wash (`altAglM < 6 m`, `overWater`).
   - **Personal Ship (`'ship'`):** deep harmonic resonant drive (`46–126 Hz` root + fifth + octave) + Mach-swept aerodynamic slipstream (`360–3_410 Hz`) scaling strictly by `airDensity` -> exact `0` slipstream in vacuum while muffling hull-conducted drive resonance smoothly (`~420–640 Hz` LP).
   - **Suit boost (`'suit'`):** exact `0.0` silence while walking (`!boostActive`), activating crisp mid-air jet-dash surge only while boosting.
   - **Boost chord swells:** smooth monotonic harmonic fifth + ninth swell (`160 ms` attack / `300 ms` release, subtly tracking capacitor `energy`), zero strobe or abrupt clicks.
   - **Accessibility & safety:** bit-identical mono collapse (`left[i] === right[i]` when `mono: true`), comfort bank-angle stereo tilt (`writeConstantPowerPan`), full `NaN`/`Infinity` input guards, `safeSampleRate`, Nyquist frequency clamping (`0.44 * sr`), soft peak limiting (`<= 0.72`), and `flushDenormal` on every sample and all 3 `TptSvf` filters.
3. **AudioWorklet & lazy user-gesture controller (`packages/audio/src/craft/{protocol,worklet,player}.ts`):**
   - `CraftAudioProcessor` (`'arcward-craft'`): runs `CraftAudioVoice` with zero allocations inside `process()` and synchronous cold-start `processorOptions.initialParams`.
   - `createCraftAudioController(ctx?, opts?)`: allocates zero Web Audio nodes when idle (`tier === 'none'` or before `unlock()` user gesture per `25-audio.md`), streams delta-checked param updates (`0` messages when unchanged), supports direct `updateTelemetry(CraftTelemetry)` wiring for PR 2/2 (`apps/web/src/craft/audio.ts`), isolates worklet `connect()` / `port` errors via `safeTeardownWorklet(..., node !== null)`, and provides strictly idempotent `dispose()` (never closing caller-owned `AudioContext`).
4. **Additive exports (`packages/audio/src/index.ts`):**
   - Strictly additive re-exports for `craft/{types,voice,player}.ts`.

## Verification & Measurements

- **TDD Red (before implementation):** `pnpm --filter @arcward/audio exec vitest run --project node src/craft/craft.test.ts` -> `9 failed (9)`.
- **Node unit suite (`packages/audio`):**
  - `src/craft/craft.test.ts`: **9/9 PASS** (covers adversarial non-finite sanitization, `CraftTelemetry` mapping, exact `0` vacuum slipstream, idle/muted/suit silence, Flycycle vs Personal Ship acoustic differentiation & boost chord swells, vacuum muffled drive, bit-identical mono collapse, zero-alloc frame reuse, `8 kHz`/`96 kHz` & `right === null` guards, lazy user-gesture lifecycle, and `connect()` throw teardown).
  - Full `@arcward/audio` Node suite: **16/16 files, 94/94 tests PASS**.
  - **CPU budget (`@arcward/perfkit` `measureBudget`, 100 blocks × 128 frames @ 48 kHz):** normalised **`22.96 us/block` (`0.0230 ms`, `runnerFactor = 1.00x`)** vs **`100 us` (`0.10 ms`)** budget (**4.35× headroom**, zero per-block heap allocations, zero fixed single-run `performance.now()` assertions).
- **Chromium `chromium-isolated` AudioWorklet test:**
  - `pnpm --filter @arcward/audio exec vitest run --project chromium-isolated src/craft/player.browser.test.ts`: **1/1 file, 2/2 tests PASS** (`3.03 s`; verifies real `OfflineAudioContext` Flycycle boost, Personal Ship vacuum attenuation, bit-identical mono collapse, idle silence, and live `AudioContext` unlock/update/dispose).
- **Static & build checks:**
  - `pnpm biome check packages/audio`: `69` files, `0` errors, `0` warnings.
  - `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
  - `TURBO_SCM_BASE=origin/main pnpm turbo run typecheck lint --affected`: PASS (`4/4` across `@arcward/audio`, `@arcward/web`).
  - `pnpm --filter @arcward/web build`: PASS (`472` modules, `551 ms`).

## Remaining / Follow-up

- **PR 2/2 (`apps/web/src/craft/audio.ts` + lazy hook in `apps/web/src/flags/craft.ts`, `Closes #1099`, `Refs #331`):** Wire `createCraftAudioController` to `subscribeCraftTelemetry(app, ...)` strictly behind `?flags=craft` once PR 1/2 (`#1136`) lands on `main`.
