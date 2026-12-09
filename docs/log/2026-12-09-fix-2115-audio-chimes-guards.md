# Session Log — 2026-12-09 — Fix #2115: `@arcward/audio` Chimes Guards

- **Agent / Model:** `m2-craft` (`antigravity gemini-4-neon`)
- **Issue:** `#2115`
- **Branch:** `antigravity/fix-2115-audio-chimes-guards`
- **Scope:** Strictly `packages/audio/src/chimes/{start.ts,params.ts,voice.ts,chimes.test.ts}` + this session log.

## Summary of Changes
1. **`packages/audio/src/chimes/start.ts`**:
   - Guarded nullish `opts` in `startChimeAudio()`.
   - Guarded nullish/non-object `ev?.data` in `workletNode.port.onmessage`.
   - Wrapped `output.gain.value = safe` fallback inside `try/catch` in `setVolume()`.
   - Added `.unref?.()` on the underrun polling `setInterval`.
2. **`packages/audio/src/chimes/params.ts`**:
   - Guarded nullish/short `out` buffer in `fillScaleFrequenciesHz()`.
   - Guarded nullish/non-object `input`/`patch`/`params` in `sanitizeChimeParams()`, `mergeChimeParams()`, and `computeChimeTargets()`.
3. **`packages/audio/src/chimes/voice.ts`**:
   - Guarded `render()` against nullish `left`.
   - Added non-finite guard in `softLimit()` (`±PEAK_CEILING` / `0` instead of `Infinity / Infinity = NaN`).
   - Added `flushDenormal(g)` on `this.#currentGain`.
4. **`packages/audio/src/chimes/chimes.test.ts`**:
   - Added regression test `#2115` covering nullish params/buffers/port messages, nullish `opts`/`patch`, and readonly `gain.value` fallback.

## Verification & Measurements
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/audio run typecheck`: PASS
- `biome check packages/audio/src/chimes`: PASS (`0` issues)
- `pnpm --filter @arcward/audio exec vitest run --project node src/chimes/chimes.test.ts`: ALL tests PASS.
