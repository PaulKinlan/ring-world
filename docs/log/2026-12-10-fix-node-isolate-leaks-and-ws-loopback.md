# 2026-12-10 — Fix Shared Chromium IPv6 `::1` Stall & `nodeIsolate: false` Cross-File Leaks

- **Agent:** `antigravity gemini-4-neon` (`testkit-fix`)
- **Branch:** `antigravity/fix-node-isolate-leaks-and-ws-loopback`
- **Scope:**
  - `packages/testkit/src/provider.ts`, `packages/testkit/src/provider.test.ts`
  - `tools/check/src/run-check.ts`
  - `packages/render/src/models/store.ts` + 11 `@arcward/render` Node test files (`ambient/resources.test.ts`, `atmosphere-hifi/guards.test.ts`, `atmosphere-hifi/lifecycle.test.ts`, `echo-stones/pass.test.ts`, `frame/uniforms.test.ts`, `shadows/cascade-part.test.ts`, `shadows/producers.test.ts`, `sky/guards.test.ts`, `sky/lifecycle.test.ts`, `water/wasm.test.ts`, `weather-terminator/pass.test.ts`)
  - `apps/web/src/flags/audio-soundscape.test.ts`
  - `apps/web/src/perf-profiler/boot.ts`

## Root Causes & Fixes
1. **Shared Chromium `ARCWARD_BROWSER_WS_ENDPOINT` 5–30 s per-package stall:**
   - Playwright's `chromium.launchServer()` without an explicit `host` binds IPv6 `ws://[::1]:<port>/...` on macOS, causing Vitest browser clients connecting across packages to stall for 5–30 s before falling back to local launches.
   - Bound `host: '127.0.0.1'` by default in both `packages/testkit/src/provider.ts:startSharedBrowserServer()` and `tools/check/src/run-check.ts:startSharedBrowserServer()`, started the shared server immediately before Phase 2b (`test:browser`) rather than holding it idle through Phase 2a, and passed loopback `NO_PROXY`/`no_proxy` (`127.0.0.1,localhost`).
   - Measured across 3 sequential Chromium suites (`@arcward/testkit`, `@arcward/rng`, `@arcward/ringspec`):
     - Before (`ws://[::1]:...`): **`31.16 s`**, **`31.13 s`**, **`31.11 s`**
     - After (`ws://127.0.0.1:...`): **`607 ms`** (`51.3×`), **`526 ms`** (`59.2×`), **`893 ms`** (`34.8×`)!
2. **`@arcward/render` `nodeIsolate: false` cross-file WebGPU global leaks (`models/store.test.ts` & `device/gpu-timer.test.ts`):**
   - 11 render Node test files directly assigned partial `globalThis.GPUBufferUsage` / `GPUTextureUsage` / `GPUShaderStage` / `GPUMapMode` stubs without restoring them, leaving `GPUBufferUsage.VERTEX` / `INDEX` / `MAP_READ` undefined for later files in the same worker.
   - Converted all 11 files to `vi.stubGlobal(...)` + `afterEach`/`afterAll` `vi.unstubAllGlobals()`, and hardened `packages/render/src/models/store.ts` to verify `typeof GPUBufferUsage.VERTEX === 'number'` before using global constants.
   - Verified under worst-case single-worker shuffle (`vitest run --project node --maxWorkers=1 --sequence.shuffle --sequence.seed=1796914570939`): **`286/286` files (`1,991/1,991` tests) PASS in `27.28 s`**.
3. **`@arcward/web` `nodeIsolate: false` leaks (`flags/audio-soundscape.test.ts` & `perf-profiler/boot.ts`):**
   - `audio-soundscape.test.ts` called `vi.useFakeTimers()` before lazy dynamic imports (`soundscape-boot.ts`, `world-probe-fallback.ts`, `@arcward/audio`, `@arcward/light`, `@arcward/ui`) had finished transforming under heavy parallel load, racing `advanceTimersByTimeAsync()` against Vite module transform I/O — and an assertion failure skipped `dispose()`, leaking `activeSoundscapeCount` into later tests. Pre-warmed the lazy modules once in `beforeAll` and tracked every `flag.apply(app)` disposer for guaranteed `afterEach` teardown.
   - `apps/web/src/perf-profiler/boot.ts` restored a stopped earlier instance to `globalThis.__arcwardPerfProfiler` when two profiler instances stopped out of LIFO order (`c1.stop(); c2.stop()`). Switched to a live-instance stack so stopping in any order cleanly restores the next live instance or deletes the global.
   - Verified under worst-case single-worker shuffle (`vitest run --project node --maxWorkers=1 --sequence.shuffle --sequence.seed=1796914581335 src/`): **`241/241` files (`1,408/1,408` tests) PASS in `17.94 s`**.

## Verification
- `pnpm check --strict` and full 27-package `turbo run test:node --force --concurrency=50%` results recorded on the PR.
