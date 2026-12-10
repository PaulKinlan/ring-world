# 2026-12-10 — Core `@arcward/audio` Building Worklet & Click-Safety Hardening

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-audio-building-worklet-click-safety`
- **Scope:** `packages/audio/src/building/{start.ts,worklet.ts,building.test.ts}`

## What Changed

1. **`packages/audio/src/building/start.ts`**
   - Guarded nullish/non-object `opts` and non-function `onCue` in `startBuildingAudio()`.
   - Short-circuited `ensureBooted()` when `ctx.state === 'closed'` so closed contexts never allocate `GainNode` / `AudioWorkletNode` or reject unhandled.
   - Upgraded `applyOutputGain()` to clamp `ctx.currentTime` to `>= 0`, invoke `cancelAndHoldAtTime(t)` (with `cancelScheduledValues(t)` fallback) before `setTargetAtTime(gain, t, tauS)` for click-free overlapping ramps, skip closed contexts, and isolate detached/readonly `AudioParam.value` fallbacks.
   - Guarded `workletNode.port.onmessage` against nullish/malformed `ev?.data` or non-numeric `m.id`.
   - Isolated every `obs.event`, `obs.count`, and `obs.error` call inside `try/catch` helpers (`safeObsEvent`, `safeObsCount`, `safeObsError`) so telemetry failures never disrupt audio lifecycle or teardown.
2. **`packages/audio/src/building/worklet.ts`**
   - Guarded non-object/array `options?.processorOptions`, non-finite global `sampleRate` (defaulting to `48_000`), optional `this.port`, non-array `outputs`, and bare `registerProcessor(...)` (`typeof registerProcessor === 'function'`).
3. **`packages/audio/src/building/building.test.ts`**
   - Added regression coverage for closed-context short-circuit, nullish `opts`, click-free `cancelAndHoldAtTime` + negative `currentTime` clamp, malformed port messages, and throwing `obs.*` isolation.

## Verification

- `./node_modules/.bin/biome check packages/audio/src/building/`: **12 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/audio` Node Vitest (`src/building/`): **2/2 files, 11/11 PASS** (`0.0165 ms`/block TS, `0.0019 ms`/block WASM vs `0.25 ms` budget)
