# 2026-12-09 — `fix(audio/fauna)` (#1651)

- **Tool / Model:** Antigravity (`gemini-4-neon`, `@water-border`)
- **Issue:** #1651
- **Branch:** `antigravity/fix-1651-audio-fauna-guards`
- **Owned files:** `packages/audio/src/fauna/{voice.ts,player.ts,fauna.test.ts}`, `docs/log/2026-12-09-fix-1651-audio-fauna-guards.md`

## What changed

1. **Frame count & buffer bounds guards (`packages/audio/src/fauna/voice.ts`):**
   - Validated `Number.isFinite(frames) && frames > 0` and clamped `n = Math.min(Math.floor(frames), left.length, right ? right.length : left.length)` at the top of `FaunaVoice.render()` so non-finite, negative, fractional, or over-length `frames` never poison `#smoothEnv`/call timers with `NaN` or overrun shorter stereo buffers.
2. **Mono downmix & filter/voice hygiene (`packages/audio/src/fauna/voice.ts`):**
   - Downmixed `(sumL + sumR) * 0.5` before shelter lowpass filtering when `mono === true`, preserving right-panned wildlife calls active when `mono` toggles on (and resetting `#shelterLpR` on mono entry so stale stereo filter state never leaks back).
   - Reset `#insectBpA` and `#insectBpB` when insect stridulation stops (`insectGain <= 0.001`).
   - Updated `GliderBank.trigger()` and `HerdBank.trigger()` to steal the oldest active slot (`max timeS`) instead of always overwriting slot `0`.
3. **Async `addModule` fencing & `setVolume` guard (`packages/audio/src/fauna/player.ts`):**
   - Added monotonic `startGen` token incremented in `teardownWorklet()` and `ensureWorkletStarted()` to fence post-`await audioWorklet.addModule()` worklet creation, `onprocessorerror`, and `.catch()` failure handling, and reset `hasSent = false` in `teardownWorklet()`.
   - Sanitized non-finite `audioCtx.currentTime` to `0` in `setVolume()` and fell back to `output.gain.value = masterVolume` if `setTargetAtTime` throws.
4. **Regression tests (`packages/audio/src/fauna/fauna.test.ts`):**
   - Verified non-finite/negative/fractional/over-length `frames`, hard-right call preservation when switching to `mono = true`, `setVolume` non-finite `currentTime` + fallback, and `startGen` async `addModule` fencing on `dispose()`.

## Checks & measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/audio exec tsc --noEmit`: PASS (`0` errors)
- `pnpm --filter @arcward/audio exec biome check .`: PASS (`114` files, `0` issues)
- `pnpm --filter @arcward/audio exec vitest run --project node src/fauna/`: **1/1 file, 7/7 tests PASS** (`13.63 us/block` vs `350 us` real budget)
- `pnpm --filter @arcward/audio exec vitest run --project chromium-isolated src/fauna/start.browser.test.ts`: **1/1 file, 2/2 tests PASS** (`447 ms`)
