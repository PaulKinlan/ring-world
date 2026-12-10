# 2026-12-10 — Perf Profiler v2 & True Whole-Frame GPU Timing (`feat-perf-profiler-v2`)

- **Tool / Model:** Antigravity (`antigravity gemini-4-neon`, swarm worker `markings-ui`)
- **Branch:** `antigravity/feat-perf-profiler-v2`
- **Depends on:** `#4650` (`@arcward/core` `GPU_FRAME_METRIC = 'gpu.frame'`, `GPU_SPAN_METRIC = 'render.gpu_span'`)
- **Scope:**
  - `packages/render/src/device/gpu-timer.ts` & `packages/render/src/device/gpu-timer.test.ts`
  - `packages/render/src/frame/renderer.ts`
  - `packages/render/src/worker.ts`
  - `apps/web/src/perf-profiler/device.ts`
  - `apps/web/src/perf-profiler/model.ts`
  - `apps/web/src/perf-profiler/boot.ts`
  - `apps/web/src/perf-profiler/perf-profiler.test.ts`
  - `apps/web/src/perf-profiler/perf-profiler.browser.test.ts` (new)
  - `apps/web/src/app.ts`
  - `apps/web/src/bench/collect.ts`
  - `docs/log/2026-12-10-feat-perf-profiler-v2.md`

## What Changed
1. **True Whole-Frame GPU Timing (`packages/render/src/device/gpu-timer.ts`):**
   - Emits `GPU_FRAME_METRIC` (`gpu.frame`, true per-timed-frame pass sum in ms) and `GPU_SPAN_METRIC` (`render.gpu_span`, true GPU wall-clock span `maxEnd - minBegin` across timed passes in ms using zero-allocation 32-bit `(hi, lo)` u64 comparisons, exposing inter-pass GPU pipeline bubbles/stalls), plus `render.gpu_passes` gauge.
   - `Renderer` (`frame/renderer.ts`) emits low-frequency zero-alloc scene workload gauges (`render.terrain.drawn`, `render.draws`, `render.triangles` when exposed by passes), and `worker.ts` emits `render.adapter` (`isFallbackAdapter`, `hasShaderF16`, `hasTimestampQuery`) on startup.
   - Guarded `FrameProfilerRing` and `apps/web/src/bench/collect.ts` so `gpu.frame` and `render.gpu_span` are never counted as individual passes or double-counted into `gpuSumP50Ms`/`gpuSumP95Ms`.
2. **Perf Profiler Report v2 (`apps/web/src/perf-profiler/`):**
   - **Fixed `fpsEst`:** computes true throughput FPS from `meanMs` (`1000 / meanMs`) and exposes both `fpsMean` and `fpsMedian` (`1000 / p50Ms`) so VSync-quantized drops never disguise themselves as 60 FPS.
   - **Fixed stale-pass pollution:** tracks per-flush epoch in `FrameProfilerRing` so boot-only / inactive passes (e.g. `tonemap` `count: 2` after `post` mounts) are excluded from active `passes` and `gpuSumP50Ms`/`gpuSumP95Ms` (surfaced separately in optional `inactivePasses`).
   - **Whole-frame GPU metrics:** exposes `gpuFrameP50Ms`, `gpuFrameP95Ms`, `gpuWallP50Ms`, `gpuWallP95Ms`, and `gpuTimerSkipped`, and displays `gpuFrameP50Ms` in the profiler HUD.
   - **Rich `environment` block:** `buildSha`, `flags`, `qualityTier`, `canvasWidth`, `canvasHeight`, `dpr`, `renderWidth`, `renderHeight`, `dynresScale`, `dynresAtFloor`, `dynresSteps`, `refreshRateEstHz`, `gpuAdapter` (`vendor`, `architecture`, `description`, `isFallbackAdapter`), `crossOriginIsolated`, `hasShaderF16`, `hasTimestampQuery`.
   - **Rich `scene` & workload block:** `ring`, `ringClass`, `cameraMode` (`walk`/`fly`/`craft`), `altitudeM`, `speedMps`, `sunElevationDeg`, `timeOfDay`, `activeTerrainTiles`, `drawCalls`, `triangles`, `vramEstBytes`, `worldgenInFlight`, `tileUploads`.
   - **Per-hitch correlation (`recentHitches`, last 16 hitches `> 20 ms`):** `{ frameIdx, dtMs, tRelMs, longTaskMs?, renderCpuMs?, gpuFrameMs?, dynresScale?, tileUploads? }`.
   - **Top-level auto-diagnosis (`diagnosis`):** `{ bottleneck: 'gpu' | 'render-cpu' | 'main-thread' | 'balanced', topPasses, signals }` detecting `'gpu-over-16.7ms'`, `'vsync-quantized'`, `'dynres-at-floor'`, `'gpu-stall-gap'`, `'gpu-timer-skipped'`, `'render-cpu-heavy'`, `'main-thread-longtasks'`, `'hitches-frequent'`, and `'software-adapter'`.

## Verification
- Verified with `pnpm check --strict` (full local gate including repo checks, typecheck, lint, Node tests, Chromium browser tests, and production builds). Exact SHA and timing recorded in the PR verification comment.
