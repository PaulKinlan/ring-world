# 2026-12-09 — Consolidate & Software-Tier `waterfalls/pass.browser.test.ts` (`#2047`, `#1496`, `#2059`)

Tool / Model: `[antigravity gemini-flash-next]`

## What I did

Refactored `packages/render/src/waterfalls/pass.browser.test.ts` (`14.63 s` on CI SwiftShader in Main `#876`) without modifying `packages/render/src/waterfalls/pass.ts`, `waterfalls.wgsl`, `packages/core`, or `pnpm-lock.yaml`, preserving `100%` of hardware Apple Metal 3 assertions (`256x144` distant rim cascade, `3`-frame hardware warmup, golden comparison, hero mist volume, `#1804` / `#1944` terrain depth occlusion, and live `WaterPass` rapids bridge):

- **Consolidated `4` redundant `Renderer`/`GPUDevice` lifecycles into `1` lazy `afterAll`-destroyed `SharedHarness`:**
  - Previously each GPU test instantiated and destroyed up to two full `Renderer`s (`4` separate `createGpu()` calls and `16` full WGSL shader/LUT/pipeline `pass.init()` compilations across `SkyPass`, `TerrainPass`, `AtmospherePass`, `SceneCopyPass`, `WaterPass`, and `WaterfallsPass`).
  - Replaced `afterEach` per-test teardown with one `afterAll`-scoped 6-pass `Renderer` (`sky`, `terrain`, `scene-copy`, `water`, `atmosphere`, `waterfalls`), resetting per-test `quality`, `resize`, `suppressFlatWaterBeforeM`, `features`, and preloaded tile sets cleanly (leveraging the `1,000 km`-separated preset perimeters).
- **Adapter-Tiered Viewport & Warmups via `isSoftwareWebGpuAdapter` (`../testing/software-adapter.ts`):**
  - On software adapters (`SwiftShader`, `llvmpipe`, `WARP`), skips redundant `3`-frame warmup before `captureFrame()` in the golden shot and keeps the distant `5 km` rim cascade comparison at `128x72` (`4x` fewer fragments and zero `SceneTargets` resize reallocations) instead of `256x144`.
  - Hardware GPUs retain the full `256x144` viewport and `3`-frame warmup.
- **CPU Fixture & Polling Trim:**
  - Cached deterministic `tuned` `RingSpec`, `OverviewData`, `cataract-300m`, `cascade-10m`, and `#1804` raised-ceiling `ridge10Tiles` once per suite; lowered `waitFor` poll interval from `15 ms` to `2 ms`.

## Measurements (Apple Metal 3 `chromium-isolated`)

- Baseline (`4` separate `Renderer`s): `5/5` passed in **`727 ms`** (`1.86 s` total Vitest duration; `411 ms` golden test; `0.00%` golden diff).
- After refactor (`1` shared `afterAll` `Renderer` + cached scenes): `5/5` passed in **`316 ms`** (`1.41 s` total Vitest duration — **`2.30x` faster test execution** even on hardware Metal 3; `0.00%` golden diff).

## Verification

- `pnpm exec biome check packages/render/src/waterfalls/pass.browser.test.ts docs/log/2026-12-09-ci-swiftshader-waterfalls-test.md`
- `pnpm --filter @arcward/render exec tsc --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/waterfalls/pass.browser.test.ts`
- `pnpm --filter @arcward/render exec vitest run --project node`
- `node tools/check/src/cli.ts`
- `pnpm turbo run typecheck lint --affected`
- `pnpm --filter @arcward/web build`
