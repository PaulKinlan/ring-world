# 2026-12-10 — PR #98: Core `@arcward/audio` Stings Hardening (`packages/audio/src/stings/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
- **Task:** Harden `packages/audio/src/stings/{player.ts,voice.ts}` against nullish option bags, extreme `sampleRate` OOM buffer allocations, stale closed-context output/cache references, and throwing `obs.error` telemetry calls.

## What Changed

1. **`packages/audio/src/stings/player.ts`**
   - Guarded nullish `opts` in `createStingPlayer` and nullish `triggerOpts` in `play` (previously threw `TypeError` on `opts.createContext`/`opts.initialParams`/`triggerOpts.pan`).
   - Added `clampStingSampleRate` (`[8_000, 192_000]` Hz) protecting `createBuffer` / offline buffer rendering from malformed high sample rates.
   - Cleared stale `output`, `outputConnected`, and `cachedClick` references when `audioCtx.state === 'closed'`.
   - Isolated `obs.error(...)` inside `try/catch` in `play()` so telemetry failures never abort playback error handling.
2. **`packages/audio/src/stings/voice.ts`**
   - Clamped `sampleRate` to `[8_000, 192_000]` Hz in `StingVoice` constructor and `renderStingToBuffers` (eliminating multi-gigabyte `Float32Array` OOM/RangeError crashes on extreme rates like `1e9`).
   - Guarded nullish `opts` in `StingVoice.trigger()` and nullish `params`/`opts` in `renderStingToBuffers()`.
3. **`packages/audio/src/stings/stings.test.ts`**
   - Added regression assertions for `renderStingToBuffers('ui-click', 1e9, null, null)` clamping cleanly to `192_000` Hz, low sample rate (`500` -> `8_000` Hz), nullish `trigger()`/`createStingPlayer()`/`play()` options, and closed-context fallback.

## Verification

- `./node_modules/.bin/biome check packages/audio/src/stings/`: **7 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/audio` Node Vitest (`src/stings/`): **2/2 files, PASS**
