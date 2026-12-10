# Log: Core Bare-`/` `@arcward/audio` Procedural Ambience Hardening

- **Date:** 2026-12-10
- **Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
- **Branch:** `antigravity/fix-audio-ambience-worklet-click-safety`
- **Scope:** `packages/audio/src/ambience/{start.ts,worklet.ts,shared.ts,params.ts,params.test.ts,worklet.test.ts}`, `docs/log/2026-12-10-fix-audio-ambience-worklet-click-safety.md`

## What changed

1. **Click-free mid-ramp `setVolume` & teardown safety (`packages/audio/src/ambience/start.ts`):**
   - Clamped `t = Math.max(0, ctx.currentTime)` and invoked `cancelAndHoldAtTime(t)` (with `try/catch` fallback to `cancelScheduledValues(t)`) before `setTargetAtTime(safe, t, 0.05)` so mid-ramp volume changes never snap back and click on WebKit/Chromium; guarded non-object `opts` and isolated `obs.event` in `stop()`.
2. **Crash-proof AudioWorklet buffer fallback & negative speed guard (`packages/audio/src/ambience/worklet.ts`):**
   - Wrapped `SnapshotReader` and `ambienceViews` constructor calls in `try/catch` (falling back cleanly to `null` + `postMessage` on malformed/undersized buffers instead of killing the AudioWorklet thread), guarded non-object `processorOptions`, and clamped `this.#speedMps = Math.max(0, m.speedMps)` on `readMotion`.
3. **Seqlock nullish view safety (`packages/audio/src/ambience/shared.ts`):**
   - Added optional-chained nullish `views` / `i32` / `f32` guards on `readAmbienceSeq`, `writeAmbienceParams`, and `readAmbienceParams`.
4. **Infinite speed/height & hard-pan crosstalk fix (`packages/audio/src/ambience/params.ts`):**
   - Sanitized `heightM` and `speedMps` (`Number.isFinite`) before `windStrength`, `speedT`, and `airDensityScale` so poisoned `+Infinity` never spikes `windBodyGain`/`windWhistleGain`/`windWhistleQ`, and zeroed `< 1e-7` constant-power water pan tails (`waterPan = ±1` produces exact `0` in the opposite ear).

## Verification

- `./node_modules/.bin/biome check packages/audio/src/ambience/`: **15 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/audio` Node Vitest (`src/ambience/`): **3/3 files, 20/20 PASS** (`AmbienceVoice.render 128-frame stereo 0.00205 ms` vs `0.15 ms` budget; WASM `<= 1e-6` parity)
