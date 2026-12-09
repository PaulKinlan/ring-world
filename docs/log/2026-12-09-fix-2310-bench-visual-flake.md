# Session Log — Fix `#2310` Bench Visual First-Frame Timeout Flake

- **Date:** 2026-12-09
- **Agent:** Antigravity (`render-taa`, `hydrogen-l-tf-high`)
- **Branch:** `antigravity/fix-2310-bench-visual-flake`
- **Issue:** `Closes #2310`

## Root Cause

`tools/bench/visual/runner.ts` launches 2 concurrent software WebGPU capture pages (`resolveVisualConcurrency('software', ...) === 2`), so heavy reference views like `ref-into-the-star` compile sky/star WGSL pipelines concurrently on 2-vCPU Linux SwiftShader runners. However, `apps/web/src/bench/entry.ts` hardcoded a `30_000 ms` `Promise.race([app.firstFrame, timeout(30_000)])` deadline — causing `ref-into-the-star` to abort at `30s` (`~33.9 s` total page duration) even though `SHOT_SETTLE_BASE_MS` (`120 s`) and `VISUAL_GOTO_TIMEOUT_MS` (`90 s`) were already tuned for SwiftShader.

## What Was Changed

1. **`apps/web/src/bench/settle.ts` & `apps/web/src/bench/entry.ts`:**
   - Added `SHOT_FIRST_FRAME_DEFAULT_MS = 30_000`, `SHOT_FIRST_FRAME_MAX_MS = 180_000`, and `parseShotFirstFrameTimeoutMs(raw)` clamping `?firstFrameTimeoutMs=` into `[5_000, 180_000]` ms (preserving `30_000` default for unparameterized callers).
   - Updated `entry.ts` `shotOnly` boot flow to honor `parseShotFirstFrameTimeoutMs(params.get('firstFrameTimeoutMs'))`.
2. **`tools/bench/visual/runner.ts`:**
   - Added `VISUAL_SOFTWARE_FIRST_FRAME_TIMEOUT_MS = 90_000`, `VISUAL_HARDWARE_FIRST_FRAME_TIMEOUT_MS = 30_000`, `resolveVisualFirstFrameTimeoutMs(mode, requestedMs)`, and `isRetryableSoftwareFirstFrameTimeout(mode, view)`.
   - Forwarded `firstFrameTimeoutMs` via `buildShotUrl(...)` (`90_000` ms for `software`, `30_000` ms for `hardware`).
   - Added a 1-time serialized solo retry in `runVisualSuite` strictly for parallel (`workerCount > 1`) `software` shots whose failure matches `FIRST_FRAME_TIMEOUT_ERROR_PREFIX`, eliminating parallel shader-compile contention without weakening or skipping any visual diff assertion.
3. **`apps/web/src/bench/settle.test.ts` & `tools/bench/visual/visual.test.ts`:**
   - Added deterministic unit tests covering `parseShotFirstFrameTimeoutMs`, `resolveVisualFirstFrameTimeoutMs`, `buildShotUrl` forwarding, and `isRetryableSoftwareFirstFrameTimeout`.

## Verification

- `pnpm exec biome check` on touched files (`5` files): passed.
- `pnpm --filter @arcward/tool-bench typecheck` and `pnpm --filter @arcward/web typecheck`: passed.
- `pnpm --filter @arcward/web exec vitest run src/bench/settle.test.ts src/bench/bench.test.ts`: `2/2` files, `14/14` tests passed (`193 ms`).
- `pnpm --filter @arcward/tool-bench exec vitest run src/`: `9/9` files, `51/51` tests passed (`477 ms`).
- `pnpm --filter @arcward/tool-bench exec vitest run visual/visual.test.ts -t "bench visual unit helpers|visual comparison asset server"`: `13/13` non-GPU unit/server tests passed (`1.21 s`; browser-capture test omitted via `-t` while peer held `[gpu-lock]`).
- `node tools/check/src/cli.ts`: passed.
- `pnpm --filter @arcward/web build`: passed (`1.25 s`).
