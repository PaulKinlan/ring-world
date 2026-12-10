# 2026-12-10 — Core `@arcward/audio` Transit, Echo-Stones & System-Space Worklet & Click-Safety Hardening

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-audio-transit-echo-system-worklet-safety`
- **Scope:** `packages/audio/src/{transit,echo-stones,system-space}/**` (cohesive 3-module sibling bundle per `#6694` CI-queue pacing guidance)

## What Changed

1. **`packages/audio/src/transit/{start.ts,worklet.ts,transit.test.ts}`**
   - Guarded nullish/non-object `opts` & non-function `onCue`; short-circuited `ensureBooted()` on `ctx.state === 'closed'` before and after `addModule()`; upgraded `applyOutputGain()` with `>= 0` finite `currentTime` clamp + click-free `cancelAndHoldAtTime` (`cancelScheduledValues` fallback) before `setTargetAtTime` + isolated `param.value` fallback + closed-context skip; validated `ev?.data` & `typeof m.id === 'number'`; added `.unref?.()` on `underrun` timer; isolated all `obs.*` calls in `try/catch`; guarded `worklet.ts` (`processorOptions`, `sampleRate`, `this.port`, `outputs`/`out`, `registerProcessor`).
2. **`packages/audio/src/echo-stones/{player.ts,worklet.ts,echo-stones.test.ts}`**
   - Widened `opts` signature to `CreateEchoStonePlayerOptions | null = {}`; guarded `c.state === 'closed'` in `ensureOutput()`, `canUseWorklet()`, and post-`addModule()` startup; upgraded `setVolume()` with `>= 0` finite `currentTime` clamp + click-free `cancelAndHoldAtTime` (`cancelScheduledValues` fallback) before `setTargetAtTime`; isolated all `obs.*` calls in `try/catch`; guarded `worklet.ts` (`processorOptions`, `sampleRate`, `this.port`, `outputs`/`out`, `registerProcessor`).
3. **`packages/audio/src/system-space/{player.ts,worklet.ts,system-space.test.ts}`**
   - Guarded nullish/non-object `opts`, `typeof safeOpts.createContext === 'function'`, and throwing `createContext()` inside `tryCreateContext()`; wrapped `resumable.resume()` and `closable.close()` in `Promise.resolve(...)` so non-Promise mock returns cannot throw `.catch of undefined`; guarded `c.state === 'closed'` in `ensureOutput()` and post-`addModule()`; validated `ev?.data` & `typeof m.id === 'number'`; upgraded `setVolume()` with `>= 0` finite `currentTime` clamp + click-free `cancelAndHoldAtTime`; added `.unref?.()` on `underrun` timer; isolated all `obs.*` calls; guarded `worklet.ts` (`processorOptions`, `sampleRate`, `this.port`, `outputs`/`out`, `registerProcessor`).

## Verification

- `./node_modules/.bin/biome check packages/audio/src/transit/ packages/audio/src/echo-stones/ packages/audio/src/system-space/`: **39 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/audio` Node Vitest (`src/transit/ src/echo-stones/ src/system-space/`): **6/6 files, 51/51 PASS** (`transit` `0.0201 ms` TS / `0.0138 ms` WASM `2.84x`; `echo-stones` `11.39 us` TS / `14.50 us` WASM `1.60x`; `system-space` `15.30 us` TS / `24.68 us` WASM `2.65x`)
