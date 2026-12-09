# 2026-12-09 — Audio worklet loader & ambience bridge hardening (`#1243`)

- **Tool / model:** `antigravity gemini-4-neon` (builder `m2-audio`)
- **Issue:** Closes `#1243`

## What changed
- **`packages/audio/src/start.ts` & `packages/audio/src/ambience/start.ts`:**
  - Guarded `ready` startup after `new AudioWorkletNode(...)` against mid-startup `stopped || failed`.
  - Guarded `onprocessorerror` with `if (failed || stopped) return;` and switched teardown to `teardown(true)`.
  - Guarded `ready.catch` with `if (!failed && !stopped)` and switched teardown to `teardown(node !== null)` so `node.connect(output)` failures still post `{ type: 'stop' }` to the audio-thread processor instead of leaking it until GC.
  - Guarded `setVolume()` with finite `ctx.currentTime` fallback (`0`) and `try/catch` around `setTargetAtTime` (falling back to `output.gain.value = safe`).
- **`packages/audio/src/soundscape/start.ts`:**
  - Switched `ready.catch` teardown from `teardown(false)` to `teardown(node !== null)` and added the same finite `ctx.currentTime` / `try/catch` guard in `setVolume()`.
- **`packages/audio/src/chimes/start.ts`:**
  - Guarded `baseUnderruns` initialization with `Number.isFinite(pStats.underrunEvents)` and re-baselined when the worklet connects, preventing a startup `NaN` from permanently suppressing underrun telemetry.
- **`apps/web/src/flags/audio-ambience.ts`:**
  - Subscribed to `app.onRingChange?.(() => { hasPrev = false; })` (unsubscribing on flag dispose) so ring hot-swaps never feed stale prior-ring coordinates into velocity estimation.
  - Raised the 10 Hz teleport displacement guard from `1000 m` (`10 km/s`) to `TELEPORT_POLL_M = 50_000` so personal-ship flight speeds remain audible instead of dropping to `0 m/s`.
- **Tests:** Added targeted regressions in `packages/audio/src/start.test.ts`, `packages/audio/src/soundscape/start.test.ts`, `packages/audio/src/chimes/chimes.test.ts`, and `apps/web/src/flags/audio-ambience.test.ts`.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/audio` `typecheck` & Biome lint (`0` issues): PASS
- `@arcward/web` `typecheck` & Biome lint (`0` issues): PASS
- `@arcward/audio` Node Vitest (`src/start.test.ts`, `src/soundscape/start.test.ts`, `src/chimes/chimes.test.ts`): **3/3 files, 19/19 tests PASS**
- `@arcward/audio` Chromium isolated (`src/start.browser.test.ts`, `src/ambience/start.browser.test.ts`, `src/soundscape/start.browser.test.ts`, `src/chimes/start.browser.test.ts`): **4/4 files, 16/16 tests PASS** (`6.65 s`)
- `@arcward/web` Node Vitest (`src/flags/audio-ambience.test.ts`): **1/1 file, 5/5 tests PASS**
