# 2026-12-10 — Core `@arcward/audio` Chimes Worklet & Click-Safety Hardening

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-audio-chimes-worklet-click-safety`
- **Scope:** `packages/audio/src/chimes/{start.ts,worklet.ts,chimes.test.ts}`

## What Changed

1. **`packages/audio/src/chimes/start.ts`**
   - Short-circuited `ctx.state === 'closed'` before and after `addModule()`, and skipped `setVolume()` on closed contexts.
   - Upgraded `setVolume()` to clamp `ctx.currentTime >= 0` and call `cancelAndHoldAtTime(t)` (`cancelScheduledValues(t)` fallback) before `setTargetAtTime(safe, t, 0.05)` for click-free overlapping volume fades.
   - Isolated all `obs.count`, `obs.event`, and `obs.error` calls inside `try/catch` helpers (`safeObsCount`, `safeObsEvent`, `safeObsError`).
   - Widened `opts` type signature to `StartChimeOptions | null = {}` to match runtime nullish handling.
2. **`packages/audio/src/chimes/worklet.ts`**
   - Guarded non-object/array `options?.processorOptions`, non-finite global `sampleRate` (`48_000` fallback), optional `this.port`, non-array `outputs`/`out`, and `typeof registerProcessor === 'function'`.
3. **`packages/audio/src/chimes/chimes.test.ts`**
   - Added `vi.restoreAllMocks()` in `afterEach` and regression coverage for closed-context short-circuit, click-free `cancelAndHoldAtTime` + negative `currentTime` clamp, and throwing `obs.*` isolation.

## Verification

- `./node_modules/.bin/biome check packages/audio/src/chimes/`: **13 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/audio` Node Vitest (`src/chimes/`): **2/2 files, 17/17 PASS** (`1.28 us`/block, WASM `0.494 ms/s` `7.69x`, parity `0.000e+0`)
