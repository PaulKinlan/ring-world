# 2026-12-08 — `audio-echo-stones` PR 1/3 (`@arcward/audio` Resonance Echo-Stone DSP & Player)

- **Tool / Model:** Antigravity (`gemini-4-neon-xhigh`, `@render-trees`)
- **Task:** `docs/tasks/audio-echo-stones.md` — PR 1/3 (`Refs #193`)
- **Branch / PR:** `antigravity/feat-193-echo-stones-audio` (`PR #1028`)
- **Scope:** Strictly `packages/audio/src/echo-stones/**` + additive re-exports in `packages/audio/src/index.ts`. Zero `packages/core`, `pnpm-lock.yaml`, `packages/audio/src/soundscape/**`, or `packages/audio/src/chimes/**` edits. Strictly behind `?flags=echo-stones` (dormant / zero Web Audio allocations when idle).

## What was implemented

1. **Closed acoustic catalog & zero-allocation sanitizers (`packages/audio/src/echo-stones/types.ts`):**
   - `ECHO_STONES_FLAG = 'echo-stones'`, `ECHO_TIMBRES = ['crystal', 'brass', 'basalt', 'reed'] as const`, `ECHO_CADENCES = ['beacon', 'welcome', 'warning', 'wonder', 'farewell', 'mystery'] as const`.
   - Constants matching the spec: `ECHO_AUDIBLE_RANGE_M = 64`, `ECHO_PROXIMITY_HUM_RANGE_M = 48`, `ECHO_PLAYBACK_DURATION_S = 3.8`, `ECHO_STOP_FADE_S = 0.06`, `ECHO_DUCK_GAIN = 0.42`, `ECHO_DUCK_ATTACK_S = 0.25`, `ECHO_DUCK_RELEASE_S = 0.6`, `ECHO_PATINA_BRIGHT_HZ = 6_000`, `ECHO_PATINA_AGED_HZ = 1_800`, `ECHO_HUM_MAX_LINEAR = 0.026` (`-31.7 dBFS`, strictly `<= -30 dBFS`).
   - `EchoStonePlaybackParams`, `EchoStoneRenderFrame`, `DEFAULT_ECHO_STONE_PARAMS`, `emptyEchoStoneParams`, `emptyEchoStoneRenderFrame`, prototype-pollution-safe `Map`-backed `isEchoTimbre`/`isEchoCadence`/`resolveEchoTimbreId`/`resolveEchoCadenceId`, `sanitizeEchoSeed`, `sanitizeEchoStoneParams`, `mergeEchoStoneParams`, log-frequency `patinaCutoffHz`, and smooth monotonic `echoDistanceAttenuation`.
2. **Allocation-free harmonic/formant cadence synthesizer (`packages/audio/src/echo-stones/voice.ts`):**
   - `EchoStoneVoice`: zero heap allocations inside `render()`, `trigger()`, `stop()`, or `reset()`; safe inside an `AudioWorkletProcessor` or offline Node test render.
   - Generates a continuous subtle spatial proximity hum (`<= -30 dBFS` over `0..48 m`, exact `0` on vacuum rings via `airDensityScale`, exact `0` when inactive or `>= 48 m`).
   - `trigger(timbre, cadence, seed, patina)` renders a bit-deterministic `3.8 s` 4-note resonant cadence shaped by two pre-allocated `TptSvf` bandpass vocal-formant resonators + a warmth/age-patina `TptSvf` low-pass filter (`6_000 Hz -> 1_800 Hz` plus subtle slow pitch warmth) and constant-power stereo panning (`writeConstantPowerPan`, bit-identical `L === R` in `mono` mode while preserving `cueDirectionFromPan` directional metadata).
   - `stop()` applies a click-free `60 ms` raised-cosine fadeout to exact `0` silence.
   - Smooth ambient-wind `duckGain` envelope (`1.0 -> 0.42` over `0.25 s` during audible cadence playback, releasing smoothly back to `1.0` over `0.60 s` on finish, stop, vacuum, or walking past `ECHO_AUDIBLE_RANGE_M`).
   - Guards all inputs against `NaN`/`Infinity`, clamps sample rate via `safeSampleRate`, clamps harmonics below Nyquist (`0.44 * sr`), soft-limits into `[-0.85, 0.85]`, and flushes denormals via `flushDenormal`.
3. **AudioWorklet processor & lazy Web Audio controller (`packages/audio/src/echo-stones/{protocol,worklet,player}.ts`):**
   - `EchoStoneProcessor` (`'arcward-echo-stones'`) runs `EchoStoneVoice` with zero heap allocations inside `process()` and supports synchronous cold-start `processorOptions.initialTrigger` (eliminating MessagePort startup lag on both `OfflineAudioContext` and live `AudioContext`).
   - `createEchoStonePlayer(ctx?, opts?)`: zero cost when idle; starts strictly after user gesture (`play` / `preview`) or on an already-running caller `AudioContext` entering proximity hum range; falls back cleanly to `AudioBufferSourceNode` when `AudioWorklet` is unavailable; keeps synchronized main-thread `getDuckGain()` / `getFrame()`; isolates worklet connect/port errors via `safeTeardownWorklet(..., node !== null)`; idempotent `dispose()` closes only self-created contexts and never closes caller-provided `ctx`.
4. **Additive exports (`packages/audio/src/index.ts`):**
   - Strictly additive re-exports for `echo-stones/{types,voice,player}.ts`.

## What I learned

- Running `OfflineAudioContext` in real Chromium caught a subtle `AudioWorklet` startup nuance: `OfflineAudioContext.startRendering()` pumps audio blocks before an async main-thread `port.postMessage({ type: 'trigger' })` arrives at `processor.port.onmessage`. Delivering the cold-start trigger synchronously through `processorOptions.initialTrigger` fixed `OfflineAudioContext` rendering immediately and removed cold-start latency / potential double-trigger stutter on live `AudioContext`.
- Followed the `#1036` / `#114` rule: zero single-run `performance.now()` fixed-limit assertions in `echo-stones.test.ts` (logs median block telemetry cleanly and asserts finiteness/frame count).

## Verification & Measurements

- **TDD Red (before implementation):** `pnpm --filter @arcward/audio exec vitest run --project node src/echo-stones/echo-stones.test.ts` -> `14 failed (14)`.
- **Node unit suite (`packages/audio`):**
  - `src/echo-stones/echo-stones.test.ts`: **15/15 PASS** (`576 ms`; covers all 4 timbres × 6 cadences determinism, adversarial `NaN`/`Infinity`/prototype-pollution inputs, `<= -30 dBFS` proximity hum, exact `0` on vacuum & `>= 64 m`, click-free `60 ms` stop fade, stereo pan & mono collapse, `duckGain` `1.0 -> 0.42 -> 1.0`, monotonic spectral darkening across `patina 0 -> 0.5 -> 1`, `8 kHz`/`96 kHz` & `right === null` rendering, lazy player lifecycle, `connect()` error teardown, and fallback `AudioBufferSourceNode`).
  - Full `@arcward/audio` Node suite: **15/15 files, 85/85 tests PASS**.
  - **CPU budget measurement (`EchoStoneVoice`, 100 blocks × 128 frames @ 48 kHz):** median **`24.04 us` solo (`39.33 us` under full parallel suite)** vs **`0.10 ms` (`100 us`)** budget (**2.5–4.1× headroom**, zero per-block heap allocations).
- **Chromium `chromium-isolated` AudioWorklet test:**
  - `pnpm --filter @arcward/audio exec vitest run --project chromium-isolated src/echo-stones/player.browser.test.ts`: **1/1 file, 2/2 tests PASS** (`1.49 s`; verifies real `OfflineAudioContext` stereo panning, bit-identical mono collapse, exact vacuum silence, and live `AudioContext` preview/spatial/stop/idempotent dispose).
- **Static & build checks:**
  - `pnpm biome check packages/audio`: `62` files, `0` errors, `0` warnings.
  - `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
  - `TURBO_SCM_BASE=origin/main pnpm turbo run typecheck lint --affected`: PASS (`@arcward/audio`, `@arcward/web`).
  - `pnpm --filter @arcward/web build`: PASS (`455` modules, `866 ms`).

## Remaining / Follow-up

- PR 2/3 (`packages/sim/src/echo-stones/**`, `PR #1032`) is already merged on `origin/main`.
- Once PR 1/3 (`#1028`) merges, PR 3/3 (`packages/ui/src/panels/echo-stones/**` + `apps/web/src/echo-stones/**` + `apps/web/src/flags/echo-stones*`) can swap to real `@arcward/audio` + `@arcward/sim` imports and open Ready (`Refs #193`).
