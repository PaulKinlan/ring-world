# 2026-12-09 — Core Audio (`ambience`, `soundscape`, `wind`, `lifecycle`) Guard & Startup Hardening

- **Tool / Model:** Antigravity (`gemini-4-neon`, worker `m2-audio`)
- **Branch:** `antigravity/fix-audio-core-ambience-soundscape-guards`
- **Scope:** Strictly inside `packages/audio/src/{start.ts,start.test.ts,wind-params.ts,wind-params.test.ts,ambience/{params,shared,start,voice,worklet,params.test,voice.test}.ts,soundscape/{dsp,params,reverb,shared,start,voice,worklet,reverb.test,start.test,voice.test}.ts,worklet/{wind-voice,wind-voice.test}.ts}` (zero `packages/core` or `pnpm-lock.yaml` edits; `soundscape/cues.{ts,test.ts}`, `lifecycle.ts`, and `worklet/wind.ts` left strictly untouched).

## Summary of Changes

1. **`packages/audio/src/ambience/start.ts`, `soundscape/start.ts`, `start.ts`**:
   - Spliced pre-boot `pending` messages in `ambience/start.ts` before flushing and wrapped each `workletNode.port.postMessage(m)` in `try/catch` so a closed/detached port rejects queued `stats()` callers cleanly instead of failing `ready` or skipping `workletNode.connect(output)`.
   - Guarded nullish `opts` in `startAmbienceAudio()`, `startSoundscapeAudio()`, and `startAudio()`, and guarded nullish `ev?.data` in `workletNode.port.onmessage`.
2. **`packages/audio/src/ambience/params.ts`, `soundscape/params.ts`, `ambience/shared.ts`, `soundscape/shared.ts`**:
   - Guarded nullish/non-object `input`/`patch`/`params` in `sanitize*Params()`, `merge*Params()`, and `compute*Targets()`.
   - Validated nullish buffers with `RangeError` in `ambienceViews()`/`soundscapeViews()`, and bounded non-finite/non-positive `maxTries` + nullish `views`/`out` in `readAmbienceParams()`/`readSoundscapeParams()`.
3. **`packages/audio/src/soundscape/{dsp.ts,reverb.ts,voice.ts}`, `ambience/voice.ts`, `wind-params.ts`, `worklet/wind-voice.ts`**:
   - Hardened `flushDenormal()` across `dsp.ts`, `ambience/voice.ts`, and `worklet/wind-voice.ts` to reject `±Infinity` alongside subnormals/NaN, and flushed output samples in `AmbienceVoice.render()` and `WindVoice.render()`.
   - Initialized `SoundscapeVoice` constructor `#ambienceScratch.shelter` with `Math.max(shelter, enclosure * 0.72)` to prevent a block-0 wind level jump when starting inside an enclosed cave (while preserving un-sheltered breeze excitation for Builders' Hall metallic reverb).
   - Guarded nullish `left` buffers in `SoundscapeVoice.render()`, `AmbienceVoice.render()`, `CaveReverb.processBlock()`, and `WindVoice.render()`, non-finite `timeS`/`strength` in `WindVoice.gust()`, and nullish `v`/`out` or non-finite `maxTries` in `readMotion()`.
4. **`packages/audio/src/ambience/worklet.ts`, `soundscape/worklet.ts`**:
   - Guarded optional `options?.processorOptions`, nullish `ev?.data`, closed-port `port.postMessage` stats replies, and non-finite `m.heightM`/`m.speedMps` in `ambience/worklet.ts`.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS**
- `./node_modules/.bin/biome check` (`38` files): **PASS** (`0` issues)
- `./node_modules/.bin/tsc --noEmit -p packages/audio/tsconfig.json`: **PASS** (`0` errors)
- Node unit tests (`packages/audio`, 12 files): **12/12 files, 77/77 tests PASS** (`1.30 s`):
  - `AmbienceVoice.render` 128-frame stereo: `raw=0.00758 ms`, `norm=0.00517 ms` (budget `0.15 ms`)
  - `SoundscapeVoice` 128-frame full-load stereo: `raw=0.0544 ms`, `norm=0.0544 ms` (budget `< 0.25 ms`)
- Chromium isolated WebAudio tests (`packages/audio`, 3 files): **3/3 files, 14/14 tests PASS** (`5.53 s`, `underruns: 0`).
