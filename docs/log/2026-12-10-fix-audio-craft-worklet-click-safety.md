# 2026-12-10 — Core `@arcward/audio` Craft Worklet & Click-Safety Hardening

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-audio-craft-worklet-click-safety`
- **Scope:** `packages/audio/src/craft/{player.ts,worklet.ts,craft.test.ts}`

## What Changed

1. **`packages/audio/src/craft/player.ts`**
   - Guarded nullish/non-object `opts` and verified `typeof safeOpts.createContext === 'function'` before falling back to `defaultCreateContext`.
   - Guarded `ensureOutput()` and post-`addModule()` startup against `c.state === 'closed'` so mid-boot context closure tears down the output gain cleanly without constructing a doomed `AudioWorkletNode`.
   - Upgraded `setVolume()` to clamp `audioCtx.currentTime` to `>= 0` and call `cancelAndHoldAtTime(t)` (with `cancelScheduledValues(t)` fallback) before `setTargetAtTime(masterVolume, t, 0.05)` for click-free overlapping ramps.
   - Isolated all `obs.event` and `obs.error` calls inside `try/catch` helpers (`safeObsEvent`, `safeObsError`) so telemetry errors never disrupt audio lifecycle or teardown.
2. **`packages/audio/src/craft/worklet.ts`**
   - Guarded non-object/array `options?.processorOptions`, non-finite global `sampleRate` (defaulting to `48_000`), optional `this.port`, non-array `outputs`, and bare `registerProcessor(...)` (`typeof registerProcessor === 'function'`).
3. **`packages/audio/src/craft/craft.test.ts`**
   - Added regression coverage for nullish `opts`, non-function `createContext`, negative `currentTime` + `cancelAndHoldAtTime` volume ramping, mid-boot context closure teardown, and throwing `obs.*` isolation.

## Verification

- `./node_modules/.bin/biome check packages/audio/src/craft/`: **12 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/audio` Node Vitest (`src/craft/`): **2/2 files, 18/18 PASS** (`3.06 us`/block TS, `2.30 us`/block WASM vs `100 us` / `10 us` budgets)
