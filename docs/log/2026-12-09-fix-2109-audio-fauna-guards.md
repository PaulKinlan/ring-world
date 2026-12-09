# 2026-12-09 — fix-2109-audio-fauna-guards

**Agent:** `m2-world` (`[antigravity gemini-4-neon]`)
**Issue:** `#2109`
**Branch:** `antigravity/fix-2109-audio-fauna-guards`

## Summary

Hardened `packages/audio/src/fauna/{cues.ts,player.ts,types.ts}` against backward clock caption lockouts, stale pre-boot `'params'` replay, uncaught `createContext`/`onCue` throws, non-thenable `resume`/`close`, invalid call kinds, and nullish parameter inputs:

1. **`packages/audio/src/fauna/cues.ts`**:
   - Handled backward clock jumps (`elapsed < 0 || elapsed >= FAUNA_CUE_COOLDOWN_MS`) in `evaluateFaunaCues()` so clock rewinds never lock out wildlife WCAG captions.
   - Guarded `evaluateFaunaCues()` against nullish/non-object `tracker` or `params`.
2. **`packages/audio/src/fauna/player.ts`**:
   - Fixed pre-boot `pending` replay bug by skipping `'params'` messages while `workletLoading` and during post-construction drain (since `ensureWorkletStarted()` constructs `AudioWorkletNode` with `processorOptions.initialParams = { ...current }`), preventing stale params from reverting the newly-started worklet or evicting queued `'trigger'` messages.
   - Isolated `createCtxFn()` throws in `tryCreateContext()`, `opts.onCue()` throws in `emitCues()`, and `output.gain.value = masterVolume` fallback throws in `setVolume()`.
   - Wrapped `resumable.resume()` and `closable.close()` in `Promise.resolve(...)` to handle non-thenable returns safely.
   - Validated `isFaunaCallKind(kind)` (`'bird' | 'glider' | 'herd'`) in `triggerCall()` before waking the worklet, and guarded nullish `opts`.
3. **`packages/audio/src/fauna/types.ts`**:
   - Guarded nullish/non-object inputs across `sanitizeFaunaAudioParams()`, `mergeFaunaAudioParams()`, `isFaunaAudioActive()`, `computeFaunaActivityWeights()`, and `faunaParamsFromWorldState()`.

## Verification

- **TDD before fix:** `src/fauna/fauna.test.ts` failed reproducing backward-clock caption lockout and subsequent guards.
- **After fix:**
  - `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
  - `pnpm --filter @arcward/audio typecheck`: PASS (`0` errors).
  - `pnpm exec biome check packages/audio/src/fauna/`: PASS (`9` files, `0` issues).
  - Node `src/fauna/fauna.test.ts`: PASS (8/8 tests, `13.36 us/block` vs `350 us` budget).
  - Chromium isolated `src/fauna/start.browser.test.ts`: PASS.
