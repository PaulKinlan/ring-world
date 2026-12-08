# 2026-12-08 — Procedural ambience bed (`audio-ambience`, behind `?flags=audio-ambience`)

- **Tool / model:** Antigravity (`auto`), swarm worker `render-sky`
- **Spec:** `docs/tasks/audio-ambience.md` (staged separately in docs-only PR `#494`)
- **Branch / base:** `antigravity/audio-ambience` branched off clean green `f17123d`

## What changed

1. **`packages/audio/src/ambience/`** (additive; existing `startAudio` / `wind-params` / `WindVoice` untouched):
   - `params.ts`: exports `AUDIO_AMBIENCE_FLAG = 'audio-ambience'`, `DEFAULT_AIR_THICKNESS_M = 30_000`, `AmbienceParams`, `DEFAULT_AMBIENCE_PARAMS`, `emptyAmbienceParams`, `sanitizeAmbienceParams`, `mergeAmbienceParams`, `airDensityScale` (exact `0` in vacuum or at/above `airThicknessM`, smooth downward taper with altitude), `ringSeedToAudioSeed`, `AmbienceTargets`, `emptyAmbienceTargets`, and allocation-free `computeAmbienceTargets` (constant-power stereo water panning per `docs/design/25-audio.md` A2(a), equal-power mono collapse, shelter gain/cutoff muffling, underwater low-pass shift from `12 kHz` down to `280 Hz`, silent shadow edges per `25-audio.md`).
   - `shared.ts`: lock-free 64-byte seqlock parameter buffer (`AMBIENCE_SNAPSHOT_BYTES`, `ambienceViews`, `createAmbienceBuffer`, `writeAmbienceParams`, closure-free `readAmbienceParams`) using `SEQ_INDEX` from `@arcward/core` and `createSnapshotBuffer` from `@arcward/transport`.
   - `voice.ts`: plain-TypeScript `AmbienceVoice` (no Web Audio globals, zero allocations in `render()`, subnormal flushing via `flushDenormal`, `Math.tanh` output soft limiting): decorrelated stereo xorshift32 noise, two-band wind (low TPT SVF body + gusting band-pass air whistle with deterministic per-ring gust rates and brightness tint), dual-band water proximity bed transitioning continuously from modulated shore lapping (`waterFlow = 0`) to steady rushing flow (`waterFlow = 1`), constant-power mono collapse (`Math.SQRT1_2`), and idle fast-zeroing when all layer gains sit below `1e-6`.
   - `protocol.ts`, `worklet.ts`, `start.ts`: `AudioWorkletProcessor` `'arcward-ambience'` reading shared motion via existing closure-free `readMotion` and shared `AmbienceParams` via `readAmbienceParams` (with automatic `postMessage` fallback when not cross-origin isolated or `forceCopyParams: true`), `obs` underrun polling and lifecycle events (`audio.ambience.start`, `audio.ambience.stop`, `audio.underruns`).
2. **`packages/audio/src/index.ts`**: additive re-exports for `src/ambience/*`.
3. **`packages/audio/workbench/{index.html,main.ts}`**: added "Start ambience bed" / "Stop" buttons and live sliders for air density, shelter, water proximity, water flow, water pan, submersion, wind gain, water gain, and mono downmix while preserving the wind skeleton controls.
4. **`apps/web/src/flags/audio-ambience.ts`**: self-registered feature flag (`?flags=audio-ambience`) lazily dynamically importing `@arcward/audio` only on the first `pointerdown` or `keydown` gesture (`docs/design/31-onboarding.md`), polling `app.readLiveView()` at 10 Hz with a reused `RingPos` scratch object to feed altitude-scaled air density, wind strength, ocean shoreline proximity, and submersion, with error reporting via `obs.error` and full listener/timer/AudioContext teardown.
5. **Tests (written first):**
   - `packages/audio/src/ambience/params.test.ts` (`7` tests): sanitization of NaN/Infinity/out-of-range inputs, `airDensityScale` vacuum & lid falloff, shelter & submersion target reduction, constant-power stereo panning & mono collapse, vacuum silence & deterministic seeds, altitude attenuation preserved while `windStrengthOverride` is active, and seqlock round-trip / odd-sequence rejection.
   - `packages/audio/src/ambience/voice.test.ts` (`5` tests): monotonic shelter RMS & brightness attenuation, underwater muffling, water proximity silence/presence + flow lap-variance/brightness shift + stereo pan + sample-exact mono `L === R`, vacuum silence + seed determinism + finite bounds across abrupt extreme jumps, and 128-frame stereo quantum timing check.
   - `packages/audio/src/ambience/start.browser.test.ts` (`3` tests): headless Chromium cross-origin-isolated `OfflineAudioContext` and live `AudioContext` integration covering both lock-free `SharedArrayBuffer` and `postMessage` (`forceCopyParams: true`) paths, shelter attenuation, vacuum silence, stereo panning, `failedParamReads: 0`, and `stop()` rejecting pending/subsequent `stats()` calls.
   - `packages/audio/src/ambience/ambience.soak.browser.ts`: auto-discovered zero-underrun soak driving `startAmbienceAudio` with live 60 Hz shared `ViewSnapshot` and `AmbienceParams` updates (`shelter`, `waterProximity`, `waterFlow`, `waterPan`, `submerged`, `mono`).

## Measurements

- **`AmbienceVoice.render` (128-frame stereo quantum, 48 kHz, 2.67 ms deadline; budget `< 0.15 ms`):** median **`0.00555 ms`** (`~27.0×` faster than budget, measured in Node vitest across 11 batches × 1,000 blocks after 200-block warmup).
- **Ambience soak (`VITE_SOAK_S=10 pnpm --filter @arcward/audio exec vitest run -c vitest.soak.config.ts --silent=false src/ambience/ambience.soak.browser.ts`, 48 kHz, headless Chromium isolated, 60 Hz shared view + `AmbienceParams` writes):** `3,728` blocks, `932` `viewReads` (`0` failed), `932` `paramReads` (`0` failed), **`0` underruns**.
- **Wind skeleton soak (`VITE_SOAK_S=10 pnpm --filter @arcward/audio soak`, 48 kHz, headless Chromium isolated):** `3,726` blocks, `932` reads (`0` failed), **`0` underruns**.

## Verification

- `pnpm exec biome check packages/audio apps/web/src/flags/audio-ambience.ts` — `0` errors, `0` warnings.
- `pnpm --filter @arcward/audio typecheck` — passed.
- `pnpm --filter @arcward/web typecheck` — passed.
- `pnpm --filter @arcward/web build` — passed (verified dynamic chunk separation).
- `node tools/check/src/cli.ts` — passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/audio exec vitest run` — `6/6` files, `34/34` tests passed (existing `wind` skeleton suite `3/3` files `19/19` + new `ambience` suite `3/3` files `15/15`).
- `ambience.soak.browser.ts` & `wind.soak.browser.ts` (`VITE_SOAK_S=10`) — both passed (`0` underruns).

## Decisions & open choices

- Uses the provisional recommended defaults from `docs/design/25-audio.md`: **A2(a)** (in-worklet constant-power stereo panning with mono downmix) and **A3** (synthesized ambience beds with zero recorded assets). Keeps shadow edges strictly silent per `25-audio.md`.
- Kept `apps/web/src/flags/audio-ambience.ts` polling `app.readLiveView()` at 10 Hz instead of altering `App` or `@arcward/core`; exposing the raw view `SharedArrayBuffer` on `App` (plus feeding terrain shelter slope and stream-distance queries from worldgen/sim) can wire straight into `startAmbienceAudio` without changing `@arcward/audio`'s API.
- Tracking issue: `#514` (`Closes #514`, after docs spec PR `#494` merged at `e91fa31`).
- Round-2 Copilot review fixes: serialized/cancelled overlapping `AudioContext` transitions in `packages/audio/workbench/main.ts` (`transitionSeq` + `pendingClose`), added `computeSlabThicknessM` matching `packages/render/src/sky/geometry.ts`, retained last valid parameters when `app.readLiveView()` returns `null`, moved `new AudioContext()` + `resume()` synchronously into `onGesture`, released handle/context without starting the poll loop when `ready` rejects (plus `failed` queue guard in `start.ts`), and added unit regressions in `apps/web/src/flags/audio-ambience.test.ts`.
