# 2026-12-09 — fix-2057-audio-building-guards

**Agent:** `m2-world` (`[antigravity gemini-4-neon]`)
**Issue:** `#2057`
**Branch:** `antigravity/fix-2057-audio-building-guards`

## Summary

Hardened `packages/audio/src/building/{start.ts,voice.ts,types.ts}` against prototype-key leaks, mono output panning drop, dropped inactive params, unbounded pre-boot queues, and closed-port/callback exceptions:

1. **`packages/audio/src/building/types.ts`**:
   - Added prototype-safe `isBuildingPartAudioKind()` type guard and used it in `formatBuildingCue()` so invalid/prototype keys (e.g. `'toString'`) fall back to `'Building part'` instead of leaking native function strings into WCAG captions.
   - Guarded `sanitizeBuildingAudioParams()` and `mergeBuildingAudioParams()` against nullish inputs.
2. **`packages/audio/src/building/voice.ts`**:
   - Guarded `KIND_CODE` lookup with `Object.hasOwn()` in `trigger()`.
   - Fixed mono-output (`right === null`) panning silence by downmixing when `Boolean(params.mono) || right === null`, so hard-right (`pan = +1`) placement/removal cues remain audible on mono buffers.
   - Guarded `render()` against nullish `params` (zero-filling output cleanly instead of throwing inside the AudioWorklet).
3. **`packages/audio/src/building/start.ts`**:
   - Synced `currentParams` to an already-booted worklet node on `!wasActive -> active` transitions in both `setActive(true)` and `emitCue()`, preventing silent loss of `setParams()` updates made while inactive.
   - Wrapped `node.port.postMessage()` in `try/catch` returning `boolean` (including during `pending` flush in `ensureBooted()`) so closed/detached ports immediately reject `stats()` instead of hanging forever.
   - Coalesced pre-boot `'params'` messages via `pendingParamsIndex`.
   - Validated `isBuildingPartAudioKind(kind)` before lazily waking a dormant AudioWorklet and isolated throwing `opts.onCue` callbacks in `try/catch`.

## Verification

- **TDD before fix:** `src/building/building.test.ts` failed reproducing `"function toString() { [native code] } placed (ahead)"` caption leak and subsequent guards.
- **After fix:**
  - `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
  - `pnpm --filter @arcward/audio typecheck`: PASS (`0` errors).
  - `pnpm exec biome check packages/audio/src/building/`: PASS (`7` files, `0` issues).
  - `pnpm --filter @arcward/audio exec vitest run src/building/building.test.ts`: PASS (Node 5/5 tests, CPU budget measured via `measureBudget` well under `<= 0.25 ms/block`).
  - Chromium isolated `src/building/start.browser.test.ts`: PASS (1/1 test).
