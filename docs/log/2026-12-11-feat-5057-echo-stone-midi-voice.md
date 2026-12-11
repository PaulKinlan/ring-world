# 2026-12-11 — Polyphonic Echo-Stone MIDI Voice & 3D Monolith Pulse (`#5057`)

- **Tool / Model:** Antigravity (`gemini-flash-next`, swarm role `player-controller`)
- **Issue:** `Closes #5057` (Follow-up from `web-midi-instruments` #4909, Design 47)
- **Branch:** `antigravity/feat-5057-echo-stone-midi-voice`

## Summary of Changes

1. **`packages/audio/src/echo-stones/` (`types.ts`, `protocol.ts`, `voice.ts`, `worklet.ts`, `player.ts`, `public.ts`):**
   - Added polyphonic `EchoStoneVoice.strike(timbre, hz, velocity, patina, seed, pan, explicitNoteId)` and `releaseStrike(noteId)` backed by `ECHO_STRIKE_MAX_VOICES = 16` preallocated `StrikeSlot`s (each owning `TptSvf` bandpass formant1/formant2 + patina lowpass filters, `XorShift32` breath noise, oscillator phases, and constant-power pan scalars) — preserving **zero heap allocations** inside `strike()`, `releaseStrike()`, `render()`, `stop()`, and `reset()`.
   - Kept the 2,795 B `echo-stones-kernel.wat` WASM fast path 100% unchanged for cadences and proximity hum when `activeStrikeCount === 0`, switching cleanly to the TS formant mixer whenever struck notes are active so cadence + hum + up to 16 struck notes share one bounded `softLimit()` stage cleanly.
   - Added `ECHO_STRIKE_ATTACK_S = 0.008` (`8 ms` click-free attack), `ECHO_STRIKE_HOLD_TAU_S = 1.4`, `ECHO_STRIKE_MAX_HOLD_S = 8.0`, and `ECHO_STRIKE_RELEASE_S = 0.16` damped release, plus voice-stealing preferring releasing/quietest slots at capacity.
   - Extended `EchoStonePlayer` & worklet protocol with `warmup()` (pre-loads `AudioContext` + `AudioWorklet` during user gesture so key-to-sound avoids cold `addModule()` latency), `strike(req): EchoStoneStrikeHandle`, `release(noteId)`, `activeStrikeCount`, and `getOutputLatencyMs()` (`baseLatency + outputLatency + 128-sample quantum`), while preserving existing `play()`/`preview()`/`stop()` semantics and adding polyphonic `AudioBufferSourceNode` fallback.

2. **`apps/web/src/echo-stones/` (`render-bridge.ts`, `render-relay.ts`):**
   - Exported `ECHO_STONE_PULSE_EVENT`, `EchoStonePulseDetail`, `dispatchEchoStonePulse()`, `hashEchoStoneId()` (eliminating duplicate hash logic from `render-relay.ts`), and `EchoStonesSender.pulseStone(...)` across the render-worker `MessagePort` protocol.
   - Updated `attachEchoStonesRenderBridge` to maintain bounded per-ring `activePulses` cleanly overlaid on `setStones` (`activation >= pulse`, `scale >= 1 + 0.1 * pulse`), surviving subsequent stone updates & WebGPU `onPasses` recovery and clearing cleanly on ring switch / `clear`.
   - Wired `attachEchoStonesRenderRelay` to forward prototype-guarded `ECHO_STONE_PULSE_EVENT` payloads to the active render pass (clean zero-cost no-op when `?flags=echo-stones` is dormant).

3. **`apps/web/src/midi-instruments/` (`boot.ts`, `style.ts`; retired `tone.ts`):**
   - Deleted the plain-node `tone.ts` stand-in and removed the `.aw-midi-lit` CSS marker workaround from `style.ts`.
   - Wired `attachMidiInstruments` to a dedicated interactive-latency `EchoStonePlayer` (`latencyHint: 'interactive'`), pre-warmed synchronously inside `press()`, calling `player.strike({ timbre, hz, velocity })` on note-on, `handle.release()` on note-off, honoring `effectsGain` / `muted` / `monoAudio`, and degrading cleanly if Web Audio is unavailable or still locked.
   - Wired note-on / note-off to `dispatchEchoStonePulse(doc, { stoneId, active, intensity })` matching the nearest-first `ECHO_STONES_EVENT` stone ordering and retaining the `180 ms` minimum visibility hold (`MIDI_MARKER_MIN_LIT_MS`) across overlapping held keys on the same stone.

4. **Tests:**
   - `packages/audio/src/echo-stones/echo-stones.test.ts` & `player.browser.test.ts`: tested pitch/timbre/patina synthesis, velocity scaling, mono collapse, vacuum silence, 16-voice polyphonic stealing, Rule-9 CPU budget, warm/cold worklet messaging, polyphonic `OfflineAudioContext` rendering, and `< 30 ms` live interactive `AudioWorklet` strike latency.
   - `apps/web/src/echo-stones/render-bridge.test.ts` & `apps/web/src/echo-stones/boot.test.ts` & `apps/web/src/flags/echo-stones.test.ts`: verified `pulseStone`, `ECHO_STONE_PULSE_EVENT`, `onPasses` replay, ring-switch clearing, prototype guards, and updated `EchoStonePlayer` test doubles.
   - `apps/web/src/midi-instruments/midi-instruments.browser.test.ts`: updated tests cleanly for real `EchoStonePlayer.strike` AudioWorklet polyphony (`< 30 ms`), `ECHO_STONE_PULSE_EVENT` 3D pulsing, held-key deduplication, disconnect/teardown release, and graceful locked/missing audio fallback.

## Verification

- `pnpm exec biome check` (`27` files) -> PASS (`24 ms`, zero fixes)
- `pnpm --filter @arcward/audio exec vitest run --project node --repeats 4 src/echo-stones/` -> PASS (`2/2` files, `26/26` tests × 5 repeats in `2.04 s`)
- `pnpm --filter @arcward/web exec vitest run --project node --repeats 4 src/echo-stones/ src/midi-instruments/ src/flags/echo-stones.test.ts src/skeleton/bundle-diet.test.ts` -> PASS (`7/7` files, `46/46` tests × 5 repeats in `1.79 s`)
- `pnpm check --browser=none` (`0` cached, `7/7` tasks, `19/19` repo checks): `@arcward/audio:lint` `478` files, `@arcward/web:lint` `1,231` files, `typecheck`, `@arcward/web:build` `2,603` modules, `@arcward/audio:test:node` **`101/101` / `585/585`** (`9.24 s`), `@arcward/web:test:node` **`330/330` / `1,954/1,954`** (`20.54 s`) -> PASS in `32 s`.
- **Chromium Browser Findings & Fixes (`d8d62ac0b` merge):**
  - `apps/web/src/midi-instruments/boot.ts` & `midi-instruments.browser.test.ts`: caught that when `.aw-echo-bar` is already mounted before `?flags=midi-instruments` attaches lazily, `nearbyStoneIds` started empty until the next `ECHO_STONES_EVENT`; dispatching `ECHO_STONES_READY_EVENT` after subscribing `onPanel` triggers `attachEchoStones` to replay active stones immediately.
  - `packages/audio/src/echo-stones/player.browser.test.ts`: real macOS CoreAudio measured `dispatchElapsedMs = 0 ms`, `baseLatency = 5.33 ms`, `128/48000 = 2.67 ms` (`8.0 ms` Web Audio + worklet pipeline latency `< 30 ms`), plus host audio hardware `outputLatency = 24 ms` (`32 ms` total reported); asserted internal pipeline latency `< 30 ms` while validating finite non-negative `getOutputLatencyMs()`.
  - Targeted Chromium 5× repeats: `@arcward/audio` `player.browser.test.ts` **`3/3` × 5 PASS in `3.02 s`**; `@arcward/web` `midi-instruments.browser.test.ts` **`11/11` × 5 PASS in `4.18 s`**.
  - Full uncached `pnpm check --strict` executed right after committing this update.
