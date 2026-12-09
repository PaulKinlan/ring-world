# Log: `audio-fauna` (`#1309`)

- **Date:** `2026-12-09`
- **Tool / Model:** `[antigravity gemini-flash-next]` (`worldgen-terrain`)
- **Task Spec:** `docs/tasks/audio-fauna.md` (Wave 18, M3-B, `?flags=fauna`)
- **Issue:** `#1309`

## Summary of Changes

Implemented zero-allocation procedural wildlife audio synthesis, directional accessibility cues, and lazy user-gesture playback lifecycle in `@arcward/audio`:

- [`docs/tasks/audio-fauna.md`](../tasks/audio-fauna.md): Task specification (`audio-fauna`, Wave 18, M3).
- [`packages/audio/src/fauna/types.ts`](../packages/audio/src/fauna/types.ts): `FAUNA_AUDIO_FLAG = 'fauna'`, `FaunaAudioParams`, `FaunaActivityWeights`, `FaunaWorldAudioInput`, `FaunaBodyPlanMirror`/`ActivityCycleMirror` (matching `PR #1286`), `sanitizeFaunaAudioParams`, `mergeFaunaAudioParams`, `isFaunaAudioActive`, `computeFaunaActivityWeights` (crepuscular dawn/dusk chorus curve + air density + submersion + shelter attenuation), and `faunaParamsFromWorldState`.
- [`packages/audio/src/fauna/cues.ts`](../packages/audio/src/fauna/cues.ts): Hysteresis-debounced directional accessibility caption cue tracker (`AUDIO_FAUNA_CUE_EVENT`, `FAUNA_CUE_COOLDOWN_MS = 3_000`, `createFaunaCueTracker`, `evaluateFaunaCues`) reusing `cueDirectionFromPan` cleanly for `left`/`center`/`right` captions independent of `faunaGain`.
- [`packages/audio/src/fauna/voice.ts`](../packages/audio/src/fauna/voice.ts): Allocation-free `FaunaVoice` synthesizing 4 bird syrinx chirp slots, 2 soaring glider cry slots, 2 grazing herd formant slots + ground rustle, and dual-carrier nocturnal/twilight insect stridulation (`TptSvf` bandpass/lowpass + `XorShift32`), with strict exact-`0` vacuum/submersion silence, stereo/mono panning, and soft peak ceiling (`<= 0.85`).
- [`packages/audio/src/fauna/protocol.ts`](../packages/audio/src/fauna/protocol.ts) & [`packages/audio/src/fauna/worklet.ts`](../packages/audio/src/fauna/worklet.ts): `'arcward-fauna'` `AudioWorkletProcessor` with zero allocations inside `process()`.
- [`packages/audio/src/fauna/player.ts`](../packages/audio/src/fauna/player.ts): Lazy `createFaunaAudioController` gating Web Audio nodes behind `unlock()` and `isFaunaAudioActive`, supporting `stats()`, `triggerCall()`, `updateWorldState()`, and safe idempotent `dispose()` that never closes a caller-supplied `AudioContext`.
- [`packages/audio/src/index.ts`](../packages/audio/src/index.ts): Strictly additive alphabetical re-exports wired cleanly between `./echo-stones/voice.ts` and `./footsteps/start.ts` after `PR #1292` merged onto `origin/main`.
- Tests: `fauna.test.ts` (Node DSP, cues, lazy gate, `@arcward/perfkit` budget) & `start.browser.test.ts` (Chromium AudioWorklet `OfflineAudioContext` + live gesture unlock).

## Verification & Measurements

| Check | Result | Notes |
| --- | --- | --- |
| `biome check` (`9` files) | PASS | `0` errors, `0` warnings |
| `node tools/check/src/cli.ts` | PASS | Layers, imports, determinism, task files, wgsl, lockfile, decisions |
| `pnpm --filter @arcward/audio typecheck` | PASS | `tsc --noEmit` exit `0` |
| `vitest --project node` (`@arcward/audio`) | PASS | `19/19` files, `112/112` tests passed in `1.28 s` |
| `vitest --project chromium-isolated` (`src/fauna/start.browser.test.ts`) | PASS | `2/2` tests passed in `1.41 s` (`493 ms` tests) |
| `@arcward/perfkit` `FaunaVoice` `128`-frame block | PASS | **`18.88–25.77 us/block`** (`runnerFactor = 1.00`, budget `< 350 us`, CI cap `3.5 ms`) |
| `pnpm --filter @arcward/web build` | PASS | Verified on clean build |
