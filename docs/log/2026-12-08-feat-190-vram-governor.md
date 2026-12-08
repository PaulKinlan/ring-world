# 2026-12-08 — GPU VRAM Budget Estimator & Governor (`mem.gpu.est`, `#190`)

- **Agent / Model:** Antigravity (`gemini-pro-next`)
- **Branch:** `antigravity/feat-190-vram-governor`
- **Issue:** `#190`

## What I did

Implemented a deterministic GPU VRAM estimator, live `GPUDevice` allocation tracker, and hysteresis-guarded pressure governor in `@arcward/render` with zero edits to `@arcward/core` and zero per-frame heap allocations:

1. **`packages/render/src/device/vram.ts`:**
   - **Exact format & allocation estimators:** `formatBlockLayout`, `estimateTextureBytes` (covers every standard WebGPU uncompressed format plus `bc1..7`, `etc2`, `eac`, and `astc-*` block footprints, mip chains, 2D arrays, 3D volumes, and MSAA), and `estimateBufferBytes` (4-byte aligned).
   - **Subsystem classifier (`classifyVramSubsystem`):** routes resource labels cleanly into `'targets'`, `'terrain'`, `'shadows'`, `'assets'`, `'atmosphere'`, or `'other'` (avoiding substring collisions such as `trees.impostorAtlas` vs `post` and `water.surfaceBed` vs `surfaces`).
   - **Live `GPUDevice` accounting (`VramTracker`, `attachVramTracker`, `vramTrackerFor`):** idempotently wraps `device.createTexture`, `device.createBuffer`, `device.destroy`, and each created resource's `.destroy()` (idempotent double-destroy protection, safe prototype/own-property restoration on `detach()` and `device.lost`, zero-alloc `Float64Array` per-subsystem accounting, preserved `peakBytes` high-water mark), and emits rate-limited `obs.count(memMetric('gpu.est'), bytes)` (`>= 1000 ms`, default `1500 ms` so at most once per `obs` 1 s flush window).
   - **Hysteresis pressure governor (`VramGovernor`, `VRAM_CEILING_BYTES`):** tier ceilings (`low` / `laptop`: `512 MiB`, `high` / `hero`: `1200 MiB`), immediate escalation (`>= 70%` `elevated`, `>= 85%` `high`, `>= 95%` `critical`), `-10%` hysteresis deadband + `3000 ms` sustained dwell recovery, zero-alloc reused `VramGuidance` (`internalScaleCap` `1.0 -> 0.85 -> 0.72 -> 0.60`, `tilePoolScale` `1.0 -> 0.80 -> 0.65 -> 0.50`, `surfaceTierCap` `'2k' -> '1k'`, `csmResolutionScale` `1.0 -> 0.5`), `obs.event('gpu.vram.pressure', ...)` strictly on transitions, and zero-alloc `wrapFrameHooks(base?)`.
2. **`packages/render/src/device/device.ts` & `packages/render/src/index.ts`:**
   - Attached `vram = attachVramTracker(device)` inside `createGpu()` and exposed `Gpu.vram`.
   - Exported VRAM estimator, tracker, and governor helpers from `@arcward/render`.
3. **Tests:**
   - `packages/render/src/device/vram.test.ts` (Node): exact byte math (uncompressed, mips, 3D, arrays, MSAA, BC/ETC2/ASTC, buffers), subsystem routing, idempotent double-destroy, `obs` `mem.gpu.est` count throttling, `device.lost` detach, and governor escalation/hysteresis/dwell/`wrapFrameHooks`.
   - `packages/render/src/device/vram.browser.test.ts` (WebGPU): full live `Renderer` (`?flags=render-hifi` + `SkyPass` + `TerrainPass`) across repeated resizes (`160x90 -> 320x180 -> 128x72 -> 256x144 -> 160x90`), rapid fly-through across multiple `REBASE_M = 1000 m` rebases, `setRing()` switches, tight-ceiling `VramGovernor.wrapFrameHooks()` step-down, and `r.destroy()` zero-leak verification.

## Verification

- `npx biome check packages/render/src/device/ packages/render/src/index.ts`: **0 errors** (`7` files, `8 ms`).
- `pnpm --filter @arcward/render exec tsc --noEmit`: **0 errors**.
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render exec vitest run --project node src/device/`: **2/2 files, 11/11 tests PASS (`201 ms`)** (`gpu-timer.test.ts` 5/5, `vram.test.ts` 6/6).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/device/vram.browser.test.ts` (Apple Metal 3, silent headless Chromium): **1/1 file, 1/1 test PASS (`127 ms` / `1.30 s` total)**.

## Follow-up / Notes

- Opened as Draft PR while `#626` (`main-red`) + `#605`/`#609` CI timeout fixes land; will merge `origin/main` and flip Ready for Review once `main` is green.
