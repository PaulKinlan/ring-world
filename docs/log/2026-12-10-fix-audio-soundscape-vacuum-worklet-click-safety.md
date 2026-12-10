# Log: Core Bare-`/` `@arcward/audio` Macro-Space Soundscape Hardening

- **Date:** 2026-12-10
- **Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
- **Branch:** `antigravity/fix-audio-soundscape-vacuum-worklet-click-safety`
- **Scope:** `packages/audio/src/soundscape/{cues.ts,start.ts,worklet.ts,shared.ts,cues.test.ts,start.test.ts,worklet.test.ts}`, `docs/log/2026-12-10-fix-audio-soundscape-vacuum-worklet-click-safety.md`

## What changed

1. **Dry-vacuum `'water-rush'` phantom caption fix & `+Infinity` / malformed guards (`packages/audio/src/soundscape/cues.ts`):**
   - Previously `'water-rush'` set `airRequired: false`, causing `"Rushing water"` captions to fire even in dry airless vacuum (`airDensity === 0, submerged === 0`) while `SoundscapeVoice` emitted exact `0.0000` silence.
   - Switched `'water-rush'` to `airRequired: true, underwaterConduction: true` so sound conducts through air OR while submerged (`sub > 0.05`), eliminating dry-vacuum phantom captions while keeping underwater conduction intact.
   - Replaced bare `clamp01(...)` cue measures with `clampFinite(..., 0, 1, 0)` so poisoned `+Infinity` fields never trigger phantom captions, and guarded malformed `tracker` / array `params`.
2. **Click-free mid-ramp `setVolume` & teardown resilience (`packages/audio/src/soundscape/start.ts`):**
   - Clamped `t = Math.max(0, ...)` and invoked `cancelAndHoldAtTime(t)` (with `try/catch` fallback to `cancelScheduledValues(t)`) before `setTargetAtTime` so mid-ramp volume changes never snap back and click on WebKit/Chromium; guarded non-object `opts` and isolated `obs.event` in `stop()`.
3. **AudioWorklet constructor buffer fallback & negative speed guard (`packages/audio/src/soundscape/worklet.ts`):**
   - Wrapped `SnapshotReader` and `soundscapeViews` initialization in `try/catch` (falling back cleanly to `null` + `postMessage` channel instead of crashing the AudioWorklet thread on malformed/undersized buffers), guarded non-object `processorOptions`, and clamped `this.#speedMps = Math.max(0, m.speedMps)` on `readMotion`.
4. **Seqlock buffer & nullish view safety (`packages/audio/src/soundscape/shared.ts`):**
   - Added nullish `views` guards on `writeSoundscapeParams` and `readSoundscapeSeq`, aligned `soundscapeViews` minimum check to `SOUNDSCAPE_SNAPSHOT_BYTES` (`128`), and wrapped `new SharedArrayBuffer` in `try/catch` with `ArrayBuffer` fallback.

## Verification

- `./node_modules/.bin/biome check packages/audio/src/soundscape/`: **27 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/audio` Node Vitest (`src/soundscape/`): **9/9 files, 53/53 PASS** (`883 ms`; `128-frame stereo render 0.0188 ms`, `worldbuilding full-load 0.0212 ms` vs `< 0.25 ms` budget; CaveReverb WASM parity `1.490e-8`)
