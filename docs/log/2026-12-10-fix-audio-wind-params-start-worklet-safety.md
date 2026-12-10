# Log: Core `@arcward/audio` Wind Params, `startAudio` & Wind Worklet Hardening

- **Date:** 2026-12-10
- **Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
- **Branch:** `antigravity/fix-audio-wind-params-start-worklet-safety`
- **Scope:** `packages/audio/src/{wind-params.ts,start.ts,worklet/wind.ts,wind-params.test.ts,start.test.ts}`, `docs/log/2026-12-10-fix-audio-wind-params-start-worklet-safety.md`

## What changed

1. **Non-finite `+Infinity` wind spike fix (`packages/audio/src/wind-params.ts`):**
   - Tightened `clamp01` to reject `!Number.isFinite(x)` (previously `clamp01(Number.POSITIVE_INFINITY)` returned `1`, spiking `windStrength`, `windGain`, and `windCutoffHz` to maximum on poisoned readings), and guarded `readMotion` against missing `v.i32`/`v.f64`.
2. **Click-free mid-ramp `setVolume` & teardown safety (`packages/audio/src/start.ts`):**
   - Clamped `t = Math.max(0, ctx.currentTime)`, invoked `cancelAndHoldAtTime(t)` (with `try/catch` fallback to `cancelScheduledValues(t)`) before `setTargetAtTime(safe, t, 0.05)`, guarded non-object `opts`, and isolated `obs.event` in `stop()`.
3. **Crash-proof AudioWorklet buffer fallback (`packages/audio/src/worklet/wind.ts`):**
   - Wrapped `new SnapshotReader(opts.view, ...)` in `try/catch` (cleanly falling back to `null` + `fixedStrength` instead of crashing the worklet thread on malformed/undersized buffers) and guarded non-object `processorOptions`.

## Verification

- `./node_modules/.bin/biome check packages/audio/src/wind-params.ts packages/audio/src/start.ts packages/audio/src/worklet/ packages/audio/src/wind-params.test.ts packages/audio/src/start.test.ts`: **12 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/audio` Node Vitest (`src/wind-params.test.ts src/start.test.ts src/worklet/`): **4/4 files, 30/30 PASS** (`607 ms`; `WindVoice WASM 4.11x`)
