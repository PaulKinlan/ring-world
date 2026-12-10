# 2026-12-10 — PR #101: Core `@arcward/audio` Ambient Music Safety Hardening (`packages/audio/src/music/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
- **Task:** Harden `packages/audio/src/music/{voice.ts,start.ts,worklet.ts}` against extreme `sampleRate` OOM allocations, closed-context fallback leaks, non-function `createContext`, and malformed worklet options/outputs.

## What Changed

1. **`packages/audio/src/music/voice.ts`**
   - Clamped `sampleRate` to `[8_000, 192_000]` Hz in `AmbientMusicVoice` and `renderMusicBloomToBuffers` (eliminating multi-GB `Float32Array` OOM/`RangeError` on extreme rates like `1e9`).
2. **`packages/audio/src/music/start.ts`**
   - Verified `typeof safeOpts.createContext === 'function'` before falling back to `defaultCreateContext`.
   - Short-circuited `ensureOutput`, `unlock`, and `triggerBloom` when `audioCtx.state === 'closed'` (clearing stale `outputGain`).
   - Cleaned up `activeFallbackSources` and disconnected `src` when `src.connect()` or `src.start()` throws inside `playFallbackBloom`.
3. **`packages/audio/src/music/worklet.ts`**
   - Guarded non-object `processorOptions`, non-finite `sampleRate`, optional `this.port`, non-array `outputs` in `process()`, and `typeof registerProcessor === 'function'`.
4. **`packages/audio/src/music/music.test.ts`**
   - Added regression assertions for non-object `processorOptions`, non-array `outputs`, extreme `1e9` Hz -> `192_000` Hz and low `500` Hz -> `8_000` Hz `renderMusicBloomToBuffers` clamping.

## Verification

- `./node_modules/.bin/biome check packages/audio/src/music/`: **9 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/audio` Node Vitest (`src/music/`): **2/2 files, PASS**
