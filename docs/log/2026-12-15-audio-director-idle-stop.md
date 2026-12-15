# 2026-12-15 — Audio Director Inactive Engine Grace-Period Idle Stop (#6444, Refs #5374)

## Problem

During the Wave 65 read-only `@arcward/audio` memory/lifecycle audit, all 21 lazy AudioWorklet wrappers under `apps/web/src/audio-director/runtime/` gated initial worklet loading until entry, but `0/21` scheduled teardown (`handle.stop()`) when the active condition turned `false` (leaving a shelter, cave, storm, glacier, thermal, maglev, beacons, or swapping onto an airless vacuum ring). Every activated `AudioWorkletNode`, its WASM linear memory (`WebAssembly.Memory`), and DSP state stayed permanently active until full `audio-director` teardown.

## Design & Implementation

1. Added `AUDIO_DIRECTOR_IDLE_STOP_MS = 5_000`, `createEngineIdleStopGuard`, `stopEngineState`, and `attachEngineIdleStop` in `apps/web/src/audio-director/runtime/context.ts`:
   - Preserves smooth DSP fade-out for `5,000 ms` after `isActive` turns `false` before calling `handle.stop()` and clearing `state.handle` / `state.active` / `targets` / `params`.
   - Does not push back the deadline on repeated inactive world polls (`syncActive(false)` is idempotent while armed); supports `defer()` for transient triggers (`storm` / `excavation` `ensureStarted(true)`), cancels immediately on re-entry (`syncActive(true)`) or full `stop()`, and calls `.unref?.()` so Node runs never hang.
2. Wired `attachEngineIdleStop` + `idleStop.syncActive(...)` across all `21/21` runtime engines in `apps/web/src/audio-director/runtime/`:
   - 16 sample-gated engines (`aurora-choir`, `builders-gate`, `cave-drip`, `coral-lagoon`, `cylinder`, `desert`, `excavation`, `glacier`, `maglev`, `obsidian-steppe`, `redwood-canopy`, `shelter`, `soaring-wind`, `tidal-estuary`, `volcanic`, `water`).
   - 2 condition-gated engines (`storm`, `beacons`).
   - 3 atmospheric ambient engines (`biome`, `habitat`, `traversal`), which now also auto-stop cleanly after `5,000 ms` on airless/vacuum rings (`airDensity <= 0.01`) and restart cleanly on return to an atmospheric ring.
3. Added deterministic fake-timer unit tests in `apps/web/src/audio-director/runtime-idle-stop.test.ts` verifying fade-out grace timing, re-entry cancellation, `defer()`, post-stop restart, async `engineLoaders` non-reload while inactive, vacuum ring stop + atmospheric return restart, and zero leaked timers on `ctrl.stop()`.

## Verification

- `pnpm --filter @arcward/web exec vitest run src/audio-director/`: 23/23 test files passed (40/40 tests, 1.32s).
- Running full Stage-1 `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` on committed head next.
