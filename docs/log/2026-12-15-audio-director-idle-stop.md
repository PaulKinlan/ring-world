# 2026-12-15 — Audio Director Inactive Engine Grace-Period Idle Stop (#6444, Refs #5374)

## Problem

During the Wave 65 read-only `@arcward/audio` memory/lifecycle audit, all 21 lazy AudioWorklet wrappers under `apps/web/src/audio-director/runtime/` gated initial worklet loading until entry, but `0/21` scheduled teardown (`handle.stop()`) when the active condition turned `false` (leaving a shelter, cave, storm, glacier, thermal, maglev, beacons, or swapping onto an airless vacuum ring). Every activated `AudioWorkletNode`, its WASM linear memory (`WebAssembly.Memory`), and JS DSP buffers stayed permanently active until full `audio-director` teardown.

## Plan

1. Add a shared `createEngineIdleStopGuard` helper (`AUDIO_DIRECTOR_IDLE_STOP_MS = 5_000`) in `apps/web/src/audio-director/runtime/context.ts`.
2. Wire `idleStop.syncActive(...)` into `sync*Params` and `idleStop.cancel()` into `stop()` / `ready` error fallback across all 21 runtime engines in `apps/web/src/audio-director/runtime/` so fade-out finishes click-free over the grace period before `handle.stop()` runs, and re-entering restarts cleanly.
3. Add fake-timer unit tests verifying fade-out grace delay, re-entry timer cancellation, idle `stop()`, clean re-entry restart, and zero leaked timers/nodes on full teardown.
4. Verify with `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` and record the exact receipt.
