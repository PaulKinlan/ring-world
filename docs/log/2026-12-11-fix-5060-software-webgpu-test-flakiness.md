# Session log: fix #5060 software WebGPU & digging test flakiness

**Date:** 2026-12-11
**Agent:** `[antigravity render-trees]`
**Issue:** `#5060` (`Render browser tests fail at random under parallel software WebGPU, so pnpm check cannot pass for render changes in cloud containers`)

## Root Causes Found

1. **Deterministic Node flake (`packages/render/src/digging/pass.test.ts:1049`, `:1290`):**
   - `DiggingPass.#drainUploads` (`packages/render/src/digging/pass.ts:874`) breaks after chunk 0 when `this.#uploadSliceMs > 0 && performance.now() - startMs >= this.#uploadSliceMs`.
   - Two tests asserting `expect(pass.stats.residentChunks).toBe(2)` after enqueueing 2 chunks constructed `createDiggingPass({ reducedMotion: true })` (`L1049`) and `new DiggingPass()` (`L1290`) with default `DIG_UPLOAD_SLICE_MS` instead of `{ uploadSliceMs: 0 }`, intermittently failing `expected 1 to be 2` under heavy parallel `pnpm check` CPU load.
2. **Unthrottled parallel SwiftShader tabs in headless Linux containers (`packages/render/vitest.config.ts`):**
   - `@arcward/testkit`'s `defaultBrowserMaxWorkers()` only reduces `maxWorkers` to `1` when `CI=true`. In cloud/container Linux sandboxes where `CI` is unset and no hardware GPU exists, `chromium-isolated` spawned up to 4 parallel Chromium tabs running multi-threaded SwiftShader rasterization concurrently, causing CPU oversubscription and 4 s–60 s timeouts (`terrain`, `clouds`, `craft-boost-gates`, `device/vram`, `caves-lighting`, `cliff-spray`, `fauna`, `lagoon-turtles`, `ocean-spouts`).
3. **Brittle software-adapter GPU timestamp caps & unscaled 1080p/1440p software loops (`packages/render/src/testing/software-adapter.ts` + `58` GPU browser test files):**
   - `57` browser suites asserted `expect(p50).toBeLessThan(isSoftware ? 25.0 : <hwCap>)` (or `50.0`) on `timestamp-query` GPU timestamps under SwiftShader, failing at random (`232 ms` / `189 ms` vs `25 ms`) whenever host vCPUs stalled, despite software rasterizer timings not being a GPU performance signal (`docs/decisions/2026-12-08-rr4-real-gpu-checks.md`).
   - `18` of those suites plus `fauna/pass.browser.test.ts` unconditionally rendered `1920×1080` (`× 24`–`32` frames) and `2560×1440` (`× 24` frames) even on SwiftShader before checking `isSoftwareWebGpuAdapter`, and several suites used short `4000`–`5000 ms` `waitForPassInit` defaults during cold shader compile.

## Changes

- **`packages/render/src/digging/pass.test.ts`:** Passed `uploadSliceMs: 0` in deterministic multi-chunk drain tests (`L1049`, `L1290`), preserving all slice-budget and `NaN`-option tests unchanged.
- **`packages/render/src/testing/browser-host.ts` + `browser-host.test.ts` & `packages/render/vitest.config.ts`:**
  - Added pure unit-tested `resolveRenderBrowserParallelism(...)` and `detectLinuxHardwareRenderDevice(...)`.
  - Automatically throttles `@arcward/render` `chromium-isolated` to `{ maxWorkers: 1, fileParallelism: false }` when running under `CI=true`, `ARCWARD_WEBGPU_SOFTWARE=1`, software Vulkan/Mesa ICDs (`swiftshader`, `lvp`, `lavapipe`, `llvmpipe`, `softpipe`), or Linux hosts lacking a hardware PCI DRM `/dev/dri/renderD*` or `/dev/nvidiactl` node (`ARCWARD_RENDER_BROWSER_WORKERS` override supported).
  - Preserves full `{ maxWorkers: 4, fileParallelism: true }` speed on macOS Apple Metal 3 and real desktop hardware GPUs.
- **`packages/render/src/testing/software-adapter.ts` + `software-adapter.test.ts` & GPU browser suites (`59` files):**
  - Added `assertHardwareGpuTimestampBudget({ label, p50Ms, p95Ms, hardwareCapMs, software, sampleCount })`: always asserts finite non-negative `p50Ms` and positive `hardwareCapMs`; prints an advisory log and skips ONLY the brittle wall-clock GPU timestamp cap on software adapters (`software === true`); enforces `p50Ms < hardwareCapMs` strictly untouched on real hardware GPUs.
  - Wired all `58` GPU timestamp test files (including `signal-fires/pass.browser.test.ts` via `tierForAdapter` + `assertHardwareGpuTimestampBudget` with `3.0 ms` standalone `1440p` TBDR cap / `1.0 ms` `810p` cap under 4-worker Metal 3 contention) to `assertHardwareGpuTimestampBudget(...)` while preserving every hardware GPU budget and all functional/pixel/shader/validation/zero-NaN checks strictly active.
  - Switched the `18` unconditional `1920×1080` GPU timestamp suites + `fauna/pass.browser.test.ts` (`1080p` + `1440p`) + `signal-fires/pass.browser.test.ts` (`1440p` + `810p`) to `tierForAdapter(adapter)` (`320×180` / `640×360` on SwiftShader; full `1920×1080` / `2560×1440` on hardware GPUs), and raised `4000`–`5000 ms` `waitForPassInit` defaults in edited files to `20_000 ms`.
- **`packages/render/src/waterfalls/pass.browser.test.ts`:** Replaced flaky `setTimeout(res, 20)` waits around `occBg`/`occWithFallRo` (`L428`, `L436`) with deterministic `await ridgePass.waitForPendingPipelines()` + `await occWf.waitForPendingPipelines()` so parallel 4-worker Metal 3 shader compilation never introduces a 1-LSB pipeline specialization skew.

## Verification

- `vitest run --project node --repeats 3 src/digging/pass.test.ts src/testing/software-adapter.test.ts src/testing/browser-host.test.ts`: **`3/3` files / `18/18` tests × 4 runs PASS (`393 ms`)**.
- `@arcward/render` Biome lint (`biome check .`): **`Checked 1177 files in 677ms. No fixes applied.`**
- `@arcward/render` TypeScript (`tsc --noEmit -p tsconfig.json`): **PASS (`0` errors)**.
- Full off-GPU `pnpm check --browser=none` (`9b62e296c` merged `origin/main` `35174bd37`): **`19/19` repo checks**, `@arcward/render:test:node`, `@arcward/web:test:node` **`339/339` / `2,024/2,024`**, `7/7` tasks PASS in **`43 s`**.
- **Real Apple Metal 3 `@arcward/render:test:browser` (`apple · metal-3`, `0` cached, `maxWorkers: 4`):** **`187 passed | 1 skipped (188)` files / `551 passed | 1 skipped (552)` tests in `17.97 s`** (`19.04 s` task total).
- Final `pnpm check --strict` run on HEAD commit recorded on `PR #5124`.
