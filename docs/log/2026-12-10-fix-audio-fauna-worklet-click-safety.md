# 2026-12-10 — Historic Centennial PR #100: Core `@arcward/audio` Fauna Worklet & Click-Free `setVolume` Hardening (`packages/audio/src/fauna/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
- **Task:** Harden `packages/audio/src/fauna/{player.ts,worklet.ts}` for click-free mid-ramp AudioParam smoothing, nullish option/message/output safety, and telemetry isolation.

## What Changed

1. **`packages/audio/src/fauna/player.ts`**
   - Widened `createFaunaAudioController` to accept nullish `opts` and verified `typeof safeOpts.createContext === 'function'` before falling back to `defaultCreateContext`.
   - Guarded nullish/non-object `ev?.data` in `workletNode.port.onmessage` (eliminating `TypeError` on `m.id`).
   - Upgraded `setVolume(v)` to clamp `audioCtx.currentTime` to `>= 0` and call `cancelAndHoldAtTime(t)` (with `cancelScheduledValues(t)` fallback) before `setTargetAtTime(masterVolume, t, 0.04)` for click-free mid-ramp volume changes.
   - Isolated `obs.count`/`obs.event`/`obs.error` inside `try/catch` across underrun polling, startup, error recovery, and `dispose()`.
2. **`packages/audio/src/fauna/worklet.ts`**
   - Guarded non-object `options?.processorOptions`, non-finite `sampleRate`, optional `this.port`, non-array `outputs` in `process()`, and `typeof registerProcessor === 'function'`.
3. **`packages/audio/src/fauna/fauna.test.ts`**
   - Added regression test verifying click-free `cancelAndHoldAtTime`, negative `currentTime` clamping, nullish `opts`, and nullish `onmessage` `ev.data`.

## Verification

- `./node_modules/.bin/biome check packages/audio/src/fauna/`: **12 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/audio` Node Vitest (`src/fauna/`): **2/2 files, PASS**
