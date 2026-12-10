# 2026-12-10 — Fix `nodeIsolate: false` cross-file leaks in `gpu-timer.test.ts` and `audio-soundscape.test.ts`

- **Tool / Model:** Antigravity coordinator (`hydrogen-l-tf-high`)
- **Closes:** `#4627`

## Root causes
1. **`packages/render/src/device/gpu-timer.test.ts:481`:** Under `nodeIsolate: false` (`#4625`), earlier tests (`weather-terminator/pass.test.ts`, `sky/lifecycle.test.ts`) assigned a partial `globalThis.GPUBufferUsage` lacking `MAP_READ` and `QUERY_RESOLVE`, causing `gpu-timer.test.ts`'s top-level `if (!g.GPUBufferUsage)` guard to skip initialization.
2. **`apps/web/src/flags/audio-soundscape.test.ts:426,883`:** Test `#1172` enabled `vi.useFakeTimers()` before `../audio/world-probe-fallback.ts` (split out in `#4618`) was in Vite's module cache, racing real module transform I/O against `vi.advanceTimersByTimeAsync`. When `#1172` failed before `dispose?.()`, `activeSoundscapeCount` leaked and cascaded into `#10443`.

## Fixes
- Installed full `GPUBufferUsage` and `GPUMapMode` constants in `gpu-timer.test.ts` `beforeEach` via `vi.stubGlobal` with `vi.unstubAllGlobals()` in `afterEach`, and populated full `GPUBufferUsage` flags in `weather-terminator/pass.test.ts` and `sky/lifecycle.test.ts`.
- Pre-warmed `../audio/world-probe-fallback.ts` (alongside `@arcward/worldgen` and `../audio/soundscape-boot.ts`) in `audio-soundscape.test.ts` `beforeAll` and tracked flag disposers in `afterEach` so `activeSoundscapeCount` never leaks on assertion failure.
