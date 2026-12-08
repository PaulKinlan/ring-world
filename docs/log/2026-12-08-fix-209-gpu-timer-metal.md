# 2026-12-08 — Fix #209: attach GpuTimer `timestampWrites` to real passes for Apple Metal 3

- **Author:** Antigravity (Gemini 4 Neon High)
- **Issue:** #209 (`render/core: GpuTimer empty compute passes are elided by Apple Metal 3 (all gpu.* pass timings read 0.000 ms)`)

## What changed

- **`packages/render/src/device/gpu-timer.ts`**:
  - Replaced standalone empty compute-pass timestamp markers (`encoder.beginComputePass(marker).end()`) — which Apple Metal 3's command-buffer optimizer elides, yielding `0.000 ms` across all `gpu.*` histograms — with direct per-pass `timestampWrites` (`beginningOfPassWriteIndex` / `endOfPassWriteIndex`) attached onto real render and compute passes.
  - On timed frames (`1` in `TIME_EVERY = 4`), `GpuTimer.begin(encoder)` returns a reusable `Proxy` over `GPUCommandEncoder` that injects pre-allocated `timestampWrites` pairs (up to `MAX_PASS_WRITES = 64` passes / `128` query slots) into `beginRenderPass` and `beginComputePass` without mutating caller descriptors or clobbering existing `timestampWrites`. On non-timed frames (or when timestamps are disabled / readback ring is full), `begin(encoder)` returns the unwrapped `encoder` directly.
  - Added `beginSegment(index)` / `endSegment()` to attribute one or more sub-passes (e.g. LUT compute + fullscreen render, or terrain render + depth-probe compute) to the active segment and sum their durations into `obs.hist(gpuPassMetric(name))`.
  - Computed 64-bit nanosecond deltas via 32-bit half subtraction (`(hi1 - hi0) * 2^32 + (lo1 - lo0)`) so differences remain exact with zero `BigInt` allocation even when monotonic GPU counters exceed `2^53` ns (~104 days).
  - Requires **zero `packages/core` changes** (`FrameContext` and `RenderPass` remain unchanged, and all existing/future passes are timed automatically).
- **`packages/render/src/frame/renderer.ts`**:
  - Switched `Renderer.frame()` from `timer.mark(encoder)` to `const passEncoder = timer.begin(encoder)`, `timer.beginSegment(i)` per pass, `timer.beginSegment(ring ? passes.length : 0)` for `toneMap` + post-tonemap hooks, and `timer.endSegment()` before `timer.resolve(encoder)`.
- **`packages/render/src/device/gpu-timer.test.ts`**:
  - Added unit tests covering non-timed passthrough, direct render/compute `timestampWrites` attachment, frozen descriptor immutability, multi-pass segment summation, 64-bit nanosecond rollover above `2^53` ns, caller `timestampWrites` preservation, non-pass method/property forwarding, skipped segments (`0 ms`), `MAX_PASS_WRITES` cap, `abort()`, ring exhaustion (`gpu.timer.skipped`), and `timestamps = false`.

## Verification

- `pnpm --filter @arcward/render test`: **22/22 test files, 88/88 tests passed** (7.33 s; includes `src/device/gpu-timer.test.ts` 4/4, `src/frame/worker.browser.test.ts` end-to-end GPU histograms, `src/frame/renderer.browser.test.ts` 5/5, `src/sky/pass.browser.test.ts` 6/6, `src/terrain/pass.browser.test.ts` 7/7).
- `pnpm --filter @arcward/render typecheck`: passed.
- `pnpm biome check` on changed files: passed.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl`.

### Real Apple Metal 3 GPU verification (`darwin arm64`, `apple metal-3`, Chromium 159.0.8154.6, 1920x1080 dpr 1)

1. **`pnpm bench --gpu-check render-terrain`** (1,377.6 fps, `0.73 ms/frame`, 2,042 timed frames in last 5 s window, 0 errors):
   - Before (#209): `gpu.terrain = 0.000 ms`, `gpu.tonemap = 0.000 ms`, `gpu.depth-probe = 0.000 ms`.
   - After:
     - `gpu.terrain`: **p50 `0.388 ms`**, p95 `0.591 ms`, p99 `0.642 ms`, max `1.090 ms`
     - `gpu.tonemap`: **p50 `0.231 ms`**, p95 `0.338 ms`, p99 `0.418 ms`, max `0.809 ms`
     - `gpu.depth-probe`: `0.000 ms` (idle during fly-path frames)
     - Sum of active GPU passes (`0.388 + 0.231 = 0.619 ms`) + CPU encode/submit (`0.080 ms`) matches the measured `0.73 ms/frame` wall-clock time.
2. **`pnpm bench --gpu-check render-sky`** (2,351.3 fps, `0.43 ms/frame`, 90 timed frames in last 5 s window, 0 errors):
   - Before (#209): `gpu.sky = 0.000 ms`, `gpu.tonemap = 0.000 ms`.
   - After:
     - `gpu.sky`: **p50 `2.011 ms`**, p95 `3.778 ms`, p99 `4.293 ms`, max `4.310 ms` (non-zero Metal 3 timestamps; uncapped 2,351 fps loop overlaps multiple command buffers in flight on Metal's TBDR queue)
     - `gpu.tonemap`: **p50 `2.050 ms`**, p95 `3.857 ms`, p99 `4.293 ms`, max `4.311 ms`
