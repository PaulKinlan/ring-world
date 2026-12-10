# 2026-12-10 — Core `@arcward/audio` Survival Worklet & Click-Safety Hardening

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-audio-survival-worklet-click-safety`
- **Scope:** `packages/audio/src/survival/{start.ts,worklet.ts,survival.test.ts}`

## What Changed

1. **`packages/audio/src/survival/start.ts`**
   - Replaced hard-step `output.gain.value = ...` mutations in `setActive()` and `triggerCue()` with smooth click-free `applyOutputGain()` (`cancelAndHoldAtTime` / `cancelScheduledValues` + `>= 0` finite `currentTime` clamp + `setTargetAtTime`, with isolated `param.value` fallback).
   - Guarded nullish/non-object `opts` & non-function `onCue` in `startSurvivalAudio()`.
   - Short-circuited `ensureBooted()` when `ctx.state === 'closed'` (both before and after `addModule`) so closed contexts allocate zero nodes.
   - Guarded `workletNode.port.onmessage` against nullish/malformed `ev?.data` or non-numeric `m.id`.
   - Added `.unref?.()` on `timer = setInterval(pollUnderruns, UNDERRUN_POLL_MS)` and isolated all `obs.{count,event,error}` calls in `try/catch`.
2. **`packages/audio/src/survival/worklet.ts`**
   - Guarded non-object/array `options?.processorOptions`, non-finite global `sampleRate` (`48_000` fallback), optional `this.port`, non-array `outputs`/`out`, and `typeof registerProcessor === 'function'`.
3. **`packages/audio/src/survival/survival.test.ts`**
   - Added `afterEach(() => vi.restoreAllMocks())`, updated `setActive` test to assert smooth `setTargetAtTime` transitions, and added regression coverage for closed-context short-circuit, nullish `opts`, `cancelAndHoldAtTime` + negative `currentTime` clamp, malformed port messages, and throwing `obs.*` isolation.

## Verification

- `./node_modules/.bin/biome check packages/audio/src/survival/`: **12 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/audio` Node Vitest (`src/survival/`): **2/2 files, 12/12 PASS** (`0.0023 ms`/block TS, `0.0025 ms`/block WASM vs `0.25 ms` budget)
