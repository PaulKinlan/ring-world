# 2026-12-09 — Fix GpuTimer Segment & Pass Capacity (`#1577`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`swarm-light`)
- **Issue:** `#1577` (`bug(render/device): GpuTimer MAX_SEGMENTS = 32 silently drops tail pass timestamps (gpu.resolve, gpu.post) when > 31 passes are active`)
- **Branch:** `antigravity/fix-1577-gpu-timer-segments`

## Cause & Fix

With all M1.5 + M2–M6 opt-in render flags active, `Renderer` schedules `34+` timed segments (`passes` plus `tonemap`), exceeding the old `MAX_SEGMENTS = 32` (`MAX_PASS_WRITES = 64`) cap in `packages/render/src/device/gpu-timer.ts`. `GpuTimer.setSegments()` truncated tail segments such as `gpu.resolve` (`order: 800`) and `gpu.post` (`order: 850`), omitting them from `SceneReport.passes` and under-reporting `#onFrameTotal` to dynamic resolution scaling.

- Raised `MAX_SEGMENTS` from `32` to `64` and `MAX_PASS_WRITES` from `64` to `128` (`SLOTS = 256`, `Readback.segmentIds` remains `Uint8Array`) in `packages/render/src/device/gpu-timer.ts`. `Renderer` (`packages/render/src/frame/renderer.ts:1000`) shares the exported `MAX_SEGMENTS` constant directly.
- Added regression test in `packages/render/src/device/gpu-timer.test.ts` verifying 40 segments and 78 timed render/compute passes preserve `gpu.resolve`, `gpu.post`, and summed `onFrameTotal`.

## Verification

- `pnpm -s biome check packages/render/src/device/`
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/render typecheck && pnpm --filter @arcward/render lint`
- `pnpm --filter @arcward/render exec vitest run --project node --reporter=dot`
- `pnpm --filter @arcward/web build`
