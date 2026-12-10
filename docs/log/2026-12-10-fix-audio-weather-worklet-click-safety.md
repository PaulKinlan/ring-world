# 2026-12-10 — PR #99: Core `@arcward/audio` Weather Worklet & Click-Free `setVolume` Hardening (`packages/audio/src/weather/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
- **Task:** Harden `packages/audio/src/weather/{start.ts,worklet.ts}` with click-free mid-ramp AudioParam smoothing, nullish option/message/output guards, and telemetry isolation.

## What Changed

1. **`packages/audio/src/weather/start.ts`**
   - Guarded nullish `opts` in `startWeatherAudio(ctx, opts?)`.
   - Upgraded `setVolume(v)` to clamp `ctx.currentTime` to `>= 0` and call `cancelAndHoldAtTime(t)` (with `cancelScheduledValues(t)` fallback) prior to `setTargetAtTime(clamped, t, 0.05)` for click-free mid-ramp transitions.
   - Guarded nullish/non-object `ev?.data` in `workletNode.port.onmessage`.
   - Isolated `obs.count`/`obs.event`/`obs.error` calls inside `try/catch` across underrun polling, startup, error recovery, and `stop()`.
2. **`packages/audio/src/weather/worklet.ts`**
   - Guarded non-object `options?.processorOptions`, non-finite `sampleRate`, optional `this.port`, non-array `outputs` in `process()`, and `typeof registerProcessor === 'function'`.
3. **`packages/audio/src/weather/weather.test.ts`**
   - Added regression tests for click-free `cancelAndHoldAtTime` on `setVolume`, negative `ctx.currentTime` clamping, nullish `opts`, and nullish `onmessage` `ev.data`.

## Verification

- `./node_modules/.bin/biome check packages/audio/src/weather/`: **10 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/audio` Node Vitest (`src/weather/`): **2/2 files, PASS**
