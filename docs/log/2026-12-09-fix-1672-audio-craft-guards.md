# 2026-12-09 — `fix(audio/craft)` (#1672)

- **Tool / Model:** Antigravity (`gemini-4-neon`, `@water-border`)
- **Issue:** #1672
- **Branch:** `antigravity/fix-1672-audio-craft-guards`
- **Owned files:** `packages/audio/src/craft/{voice.ts,player.ts,craft.test.ts}`, `docs/log/2026-12-09-fix-1672-audio-craft-guards.md`

## What changed

1. **Idle filter & `#smoothedSpeed` reset (`packages/audio/src/craft/voice.ts`):**
   - Tracked `#wasActive` in `CraftAudioVoice` and reset `#smoothedSpeed = 0`, `#engineFilter`, `#slipFilter`, `#hullLp`, and cached cutoff/Q sentinels when transitioning into the fast idle-silence path (`targetMaster <= 0 && #masterEnv <= 1e-6`), so remounting a craft at standstill never replays stale high-speed slipstream or filter transients.
2. **Mono `right === null` centering & SVF coefficient caching (`packages/audio/src/craft/voice.ts`):**
   - Treated `right === null` as effective mono (`const mono = s.mono || !hasRight`) so banking (`rollRad != 0`) does not attenuate `panL` while discarding `panR` on mono outputs.
   - Cached `#lastEngineCut`, `#lastEngineQ`, `#lastSlipCut`, and `#lastHullCut` to skip 3 redundant `Math.tan()` SVF recomputations per steady-state 128-sample block.
3. **`createContext` retry storm prevention, `startGen` async `addModule` fence & `setVolume` guard (`packages/audio/src/craft/player.ts`):**
   - Added `contextAttempted` guard via `tryCreateContext()` so unavailable `AudioContext` (`createContext() === null`) is attempted at most once instead of retrying on every 60 Hz `update()`/`updateTelemetry()` tick.
   - Added monotonic `startGen` token across `teardownWorklet()`/`ensureWorkletStarted()` (resetting `hasSent = false` on teardown) to fence stale `addModule` resolutions/rejections and `onprocessorerror`.
   - Sanitized non-finite `audioCtx.currentTime` to `0` in `setVolume()` with fallback to `output.gain.value = masterVolume`.
4. **Regression tests (`packages/audio/src/craft/craft.test.ts`):**
   - Verified high-speed -> idle -> standstill remount clears stale slipstream, `right === null` ignores banking attenuation, `createContext() === null` is attempted once across repeated updates, `setVolume` handles non-finite `currentTime` + fallback, and `dispose()` fences pending `addModule`.

## Checks & measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/audio exec tsc --noEmit`: PASS (`0` errors)
- `pnpm --filter @arcward/audio exec biome check .`: PASS (`114` files, `0` issues)
- `pnpm --filter @arcward/audio exec vitest run --project node src/craft/`: **1/1 file, 11/11 tests PASS** (`22.95 us/block` vs `100 us` real budget)
- `pnpm --filter @arcward/audio exec vitest run --project chromium-isolated src/craft/player.browser.test.ts`: **1/1 file, 2/2 tests PASS** (`469 ms`)
