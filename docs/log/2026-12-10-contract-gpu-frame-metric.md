# 2026-12-10 — Contract: whole-frame GPU timing metric names (`GPU_FRAME_METRIC`, `GPU_SPAN_METRIC`)

**Agent:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
**Branch:** `antigravity/contract-gpu-frame-metric`

## What changed

Strictly additive contract change inside `packages/core/src/metric-names.ts` (re-exported by `@arcward/core` via `packages/core/src/index.ts`):

- Added `export const GPU_FRAME_METRIC = 'gpu.frame'` for the true per-frame GPU pass-sum histogram (ms), held against `FRAME_BUDGET_MS.gpu` (8 ms).
- Added `export const GPU_SPAN_METRIC = 'render.gpu_span'` for the true per-frame GPU wall-clock span (`maxEnd - minBegin` across timestamped passes in a frame, ms), also held against `FRAME_BUDGET_MS.gpu` (8 ms). Kept under `render.*` rather than `gpu.*` so naive `name.startsWith('gpu.')` pass-summing consumers never double-count it.
- Updated `classifyMetric`: both `GPU_FRAME_METRIC` and `GPU_SPAN_METRIC` classify as `{ group: 'thread', budget: 'gpu' }` for `kind === 'hist'` on `thread === 'render'` (and `null` on other threads or for `'count'`), so neither is misclassified as a `gpuPass` (preventing double-counting in `shader-debug-overlay` / pass tables) or as a `renderPhase` with `budget: 'renderCpu'`.
- Reserved `'gpu_span'` in `renderPhaseMetric` (`RangeError`, matching `'interval'`), while keeping `gpuPassMetric('frame')` and `gpuPassMetric('tick')` reserved (`RangeError`).
- Added unit tests in `packages/core/src/metric-names.test.ts` covering both constants, `classifyMetric` thread/kind gating, non-collision with `gpuPass` / `renderPhase`, and reserved helper checks.

## Downstream tasks unblocked

- Perf Profiler v2 + `GpuTimer` whole-frame pass-sum & GPU wall-span emission (`packages/render`, `packages/ui`).
- Real-GPU profiling and bottleneck fixes (`vurme-disdor` / GPU shadow + terrain passes).

## Verification

- Local unit tests and Biome check on `packages/core/`.
- Full `pnpm check --strict` across the workspace (recorded below after run).
