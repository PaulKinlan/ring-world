# 2026-12-08 audio-skeleton

Tool: Claude Code (Claude Opus 5.5). Task: `docs/tasks/audio-skeleton.md`, issue #21,
pull request #99.

## What I did

Built the sound path of design section 14 in `packages/audio`, without designing the
sound (section 25 owns that):

- `src/worklet/wind.ts`: the AudioWorklet processor `arcward-wind`. It reads the sim's
  view snapshot from shared memory through transport's `SnapshotReader` every 4 render
  quanta (about 11 ms), turns height and speed into a wind strength, and renders it.
  With no shared memory (page not cross-origin isolated) it plays at a fixed strength.
- `src/worklet/wind-voice.ts`: the synth. Stereo white noise (xorshift32, one generator
  per channel) through a TPT state-variable low-pass whose cutoff and level follow the
  strength, with two slow sine "gust" cycles. Strength is smoothed (0.4 s time constant)
  so the sound never jumps. Plain TypeScript, so Node tests cover it.
- `src/wind-params.ts`: the mapping, and `readMotion`, an allocation-free seqlock read of
  height and speed. Core's `readView` takes a closure (an allocation per call), so the
  worklet does not use it; it reads the same `VIEW_OFFSETS` with the same seqlock rule.
- `src/start.ts`: `startAudio(ctx, view, opts?) => AudioHandle`, as the task states
  (it accepts any `BaseAudioContext`, so tests can use `OfflineAudioContext`). The
  handle has `ready`, `output` (master gain), `setVolume`, `override(strength | null)`,
  `stats()`, `stop()` and `underruns`. `AUDIO_FLAG = 'audio'` names the flag; the
  app shell checks it and calls `startAudio` on the first gesture.
- Underrun counter: Chrome's `AudioContext.playbackStats.underrunEvents`, read once a
  second on the main thread; any increase goes to `obs.count('audio.underruns', n)` and
  `obs.event('audio.underrun')`. Where the browser lacks `playbackStats`, `underruns`
  is `null` and `audio.start` reports `underrunsMeasured: false`. The worklet itself
  cannot see underruns (it has no clock that runs independently of rendering).
- `workbench/`: sliders for height and speed that write a view snapshot, to hear the
  wind without the game. Waits for `pnpm wb` (app-shell) to be served; it builds with
  `vite build`.
- `pnpm soak` (in the package): a real AudioContext for 5 minutes with a 60 Hz writer
  moving the player, then the underrun count.

## Mapping (placeholder until section 25)

`strength = clamp(0.15 + 0.35 * clamp(h / 2000 m) + 0.5 * sqrt(clamp(speed / 60 m/s)))`,
gain `0.03 + 0.27 * s^2`, cutoff `250 + 2750 * s` Hz. Speed is the distance between
the snapshot's position and previous position over one 60 Hz tick; a move of 1 km or
more in a tick (teleport, seam wrap) counts as zero.

Height is `h`, metres above the foundation datum, because the view snapshot carries no
ground height. Wind therefore rises with absolute altitude, not with height above the
ground. Section 25 should decide whether wind needs height above ground (it would need a
field in the view snapshot, a `core` change).

## Checks and numbers

- `pnpm check`: passes. Package tests: 19 (Node: mapping, seqlock read, synth; browser,
  cross-origin isolated: fixed strength without shared memory, louder high and fast
  than still on the ground via `OfflineAudioContext`, and a live `AudioContext` that
  follows a snapshot change to strength 0.985 in 1.5 s with zero failed reads).
- Synth cost: 4.0 us per 128-frame stereo block in Node 22 on this container (budget
  2,667 us at 48 kHz), so about 0.15% of the audio thread.
- `process` allocates nothing: no closures, no arrays, no messages; the snapshot views
  are made once in the constructor. Messages (stats) are answered in `onmessage` only.
- Production build: `vite build` of the workbench bundles the worklet as one 3.6 kB
  script; loaded in Chromium with isolation headers it reads shared memory (strength
  0.50 at 2,000 m standing still, as the mapping says).
- Soak, 5 minutes, headless Chromium (wind and a 60 Hz snapshot writer, no game):
  - Run 1, while `pnpm check`, a `vite build` and another Chromium ran on the same
    4-core container: 103,160 blocks, 9 underruns, 6 failed snapshot reads of 25,790.
  - The read gave up after 4 tight retries, which a 60 Hz writer can outlast; raised to
    32 (still bounded, well under a microsecond). A failed read only keeps the last
    values for one more read, so the soak now allows fewer than 1 in 1,000.
  - Run 2, nothing else running: 103,349 blocks at 44.1 kHz, **0 underruns, 0 failed
    reads** of 25,838.
  - So the wind alone does not underrun; heavy CPU contention on the machine can make the
    audio thread miss, which is what the counter is for.

## Review fixes (Copilot, PR 99)

- The "louder high and fast" browser test jumped 1,500 m in one tick, which the teleport
  rule reads as zero speed; it now flies level.
- `stats()` requests left unanswered by `stop()` or a failed start now reject, and later
  calls reject at once.
- Clearing an override without shared memory now goes back to the fixed strength.
- Learned: with an `OfflineAudioContext`, port messages can arrive after rendering has
  run ahead (it renders faster than real time), so message behaviour is tested on a live
  `AudioContext` instead.

## Left for later

- The task's "zero underruns over 5 minutes with the game running" needs the walking
  skeleton (#90). The soak above runs the wind alone; rerun `pnpm soak` style checks once
  the game exists, and on Paul's computer, since headless Chromium's audio output is not
  a real device.
- Wind stays off by default: the app shell should start it only with `?flags=audio`,
  until Paul hears it.
