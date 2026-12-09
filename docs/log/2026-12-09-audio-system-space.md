# Log: `audio-system-space` (`#1441`)

- **Date:** `2026-12-09`
- **Tool / Model:** `[antigravity gemini-flash-next]` (`worldgen-terrain`)
- **Task Spec:** `docs/tasks/audio-system-space.md` (Wave 24, M6-A/B, `?flags=system-space`)
- **Issue:** `#1441`

## Summary of Changes

Implemented opt-in Wave M6-A/B procedural system-space acoustics in `@arcward/audio`:

- [`docs/tasks/audio-system-space.md`](../tasks/audio-system-space.md): Task spec defining vacuum-honest acoustics, idle zero-node gate, and real-time audio block budgets.
- [`packages/audio/src/system-space/types.ts`](../../packages/audio/src/system-space/types.ts): `SYSTEM_SPACE_AUDIO_FLAG`, `SYSTEM_SPACE_EVENT_KINDS`, `emptySystemSpaceAudioParams`, `sanitizeSystemSpaceAudioParams`, `mergeSystemSpaceAudioParams`, `computeSystemSpaceMixTargets`, `isSystemSpaceAudioActive`, and `systemSpaceParamsFromSnapshot` (strictly keeping exterior vacuum at exact `0` when depressurized at `airDensity <= 0.001`).
- [`packages/audio/src/system-space/protocol.ts`](../../packages/audio/src/system-space/protocol.ts): Typed AudioWorklet `MessagePort` protocol (`arcward-system-space`).
- [`packages/audio/src/system-space/voice.ts`](../../packages/audio/src/system-space/voice.ts): Zero-allocation `SystemSpaceVoice` synthesizing pressurized cabin life-support duct air + hull fifth resonance, frequency-climbing magnetic rim-port launch thrum, atmospheric return-entry plasma shock/rumble (`0` in vacuum), deterministic ring-seeded (`ringPaletteFromSeed`) polyphonic Builders' Gate harmonic jump chords, launch/entry/docking impulses, `TptSvf` + `XorShift32` DSP, `flushDenormal`, stereo `dockPan`, and exact L/R `mono` collapse.
- [`packages/audio/src/system-space/worklet.ts`](../../packages/audio/src/system-space/worklet.ts): `SystemSpaceProcessor` `AudioWorkletProcessor`.
- [`packages/audio/src/system-space/cues.ts`](../../packages/audio/src/system-space/cues.ts): Hysteresis-debounced directional accessibility caption tracker (`AUDIO_SYSTEM_SPACE_CUE_EVENT`, `3,000 ms` cooldown) emitting `cabin-pressurized`, `rim-launch`, `vacuum-silence`, `plasma-entry`, `gate-jump`, and `dock-seal` independently of `masterGain`.
- [`packages/audio/src/system-space/player.ts`](../../packages/audio/src/system-space/player.ts): Gesture-gated `createSystemSpaceAudioController` with lazy unlock, idle/dormant/vacuum zero-node gating, `underrunEvents` monitoring, `setSeed`, and non-destructive `dispose()` preserving caller-owned `AudioContext`s.
- [`packages/audio/src/system-space/index.ts`](../../packages/audio/src/system-space/index.ts) & [`packages/audio/src/index.ts`](../../packages/audio/src/index.ts): Public exports alphabetically ordered strictly between `./stings/` and `./weather/`.
- Tests: [`packages/audio/src/system-space/system-space.test.ts`](../../packages/audio/src/system-space/system-space.test.ts) and [`packages/audio/src/system-space/start.browser.test.ts`](../../packages/audio/src/system-space/start.browser.test.ts).

## Verification & Measurements

| Check | Result | Notes |
| --- | --- | --- |
| `biome check` | PASS | `0` errors, `0` warnings |
| `node tools/check/src/cli.ts` | PASS | Layers, imports, determinism, task files, wgsl, lockfile, decisions |
| `pnpm --filter @arcward/audio typecheck` | PASS | `tsc --noEmit` |
| `@arcward/audio` Node (`vitest run --project node`) | PASS (`22/22` files, `128/128` tests, `1.53 s`) | `system-space.test.ts` `5/5` (`177 ms`) |
| `@arcward/perfkit` `SystemSpaceVoice.render` | PASS | **`36.30 us/block`** (`raw 36.30 us`, `factor = 1.00`, budget `< 500 us`, CI cap `5.0 ms`) |
| `@arcward/audio` Chromium (`start.browser.test.ts`) | PASS (`1/1` file, `2/2` tests, `1,235 ms`, `2.60 s` total) | Live `OfflineAudioContext` stereo, exact `0` vacuum silence, gesture-unlocked `AudioContext` |
| `@arcward/web typecheck` & `build` | PASS | `524 ms` client/worklet Vite build |
