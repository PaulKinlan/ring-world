# 2026-12-09 — Harden `packages/audio/src/echo-stones/` mono downmix, vacuum SVF reset, `setVolume`, and fallback source cleanup (`Closes #1689`)

- **Tool / model:** `antigravity gemini-4-neon` (builder `m2-audio`)
- **Issue:** Closes `#1689`

## What changed
- **`packages/audio/src/echo-stones/voice.ts`**:
  - Collapsed panning to equal-power mono whenever `right === null` (`const mono = s.mono || !hasRight`) so hard-right echo stones (`pan = +1`) remain audible on single-channel outputs instead of dropping to `0`.
  - Reset `#formant1`, `#formant2`, and `#patinaLp` inside the `!audible` (vacuum / out-of-range / gain 0) fast path so stale resonant filter energy never leaks on re-entry.
- **`packages/audio/src/echo-stones/player.ts`**:
  - Guarded `setVolume()` against non-finite `audioCtx.currentTime` (`0` fallback) and added `output.gain.value = masterVolume` fallback when `setTargetAtTime` throws.
  - Called `stopFallbackSource()` inside `playFallbackBuffer()`'s `catch` block so a throwing `src.start()` never leaks a connected `AudioBufferSourceNode` in `activeBufferSource`; reset `hasSentSpatial = false` in `teardownWorklet()`.
- **`packages/audio/src/echo-stones/echo-stones.test.ts`**:
  - Added regression test covering all 4 fixes.

## Verification & Measurements
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `biome check packages/audio/src/echo-stones`: PASS (`7` files, `0` issues)
- `@arcward/audio` `tsc --noEmit`: PASS
- `@arcward/audio` Node Vitest (`src/echo-stones/echo-stones.test.ts`): **1/1 file, 16/16 tests PASS** (`542 ms`, `23.18 us`/128-frame block normalised vs `100 us` budget)
- `@arcward/audio` Chromium isolated (`src/echo-stones/player.browser.test.ts`): **1/1 file, 2/2 tests PASS** (`1.47 s`)
