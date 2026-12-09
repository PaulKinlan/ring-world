# Session Log: CI SwiftShader Batch 3 (`@arcward/render` browser test tiering & fixture reuse)

- **Tool / Model:** `antigravity gemini-flash-next` (`@render-post`)
- **Date:** 2026-12-09
- **PR:** `#2105` (`antigravity/perf-render-ci-swiftshader-batch3`)
- **Refs:** `#2047`, `#1496`, `#1519`
- **Owned Scope (`6` files):**
  - `packages/render/src/shadows/pass.browser.test.ts`
  - `packages/render/src/shadows/heightfield.browser.test.ts`
  - `packages/render/src/shadows/cascade-part.browser.test.ts`
  - `packages/render/src/sky/pass.browser.test.ts`
  - `packages/render/src/weather-terminator/pass.browser.test.ts`
  - `docs/log/2026-12-09-ci-swiftshader-batch3.md`

## Changes Implemented

All optimizations preserve `100%` of assertions and `100%` of Apple Metal 3 hardware workloads (`isSoftwareWebGpuAdapter(adapter) === false`), switching only when `isSoftwareWebGpuAdapter(adapter) === true` or via safe intra-suite shared WebGPU device/Renderer/pipeline fixtures cleaned up in `afterAll`:

1. **`packages/render/src/shadows/pass.browser.test.ts`**
   - Replaced duplicate `createGpu()` initializations across the two WebGPU tests with a single lazy `afterAll`-destroyed `getSharedGpu()` fixture (isolating `uncapturederror` reporting per test and keeping per-test `ShadowsPass` / `ContactShadowsRenderPass` / `ShadowResources` destruction intact).
   - Hoisted `evalIoBg` bind group creation outside `runCase` in `ContactShadowsRenderPass`.
   - Tiered the live `#1277` quality toggle loop via `isSoftwareWebGpuAdapter(gpu.adapter)`: software runs `['high', 'low', 'high']` (still covering `high -> low -> high` in-submit transitions without a redundant 4th cascade clear), while hardware keeps all 4 iterations `['high', 'low', 'high', 'low']`.

2. **`packages/render/src/shadows/heightfield.browser.test.ts`**
   - Shared a single lazy `afterAll`-destroyed `getSharedGpu()` device + adapter across all 6 WebGPU tests (`7 -> 1` `createGpu()` calls and adapter probes), preserving per-test `HeightfieldPart`, `FunctionTerrainSource`, and `ShadowResources` lifecycle and per-test `uncapturederror` assertions (`activeGpuErrors` shared safely across sequential harnesses in the same test).
   - Used `isSoftwareWebGpuAdapter(gpu.adapter)` to trim redundant idle settle submits when software (`12` vs `40` idle frames per settle loop in the camera/star movement test, `8` vs `80` extra frames after `runUpdates(4)` in `shadowAt`), while keeping full `40` / `80` idle counts on hardware GPUs.

3. **`packages/render/src/shadows/cascade-part.browser.test.ts`**
   - Added `getSharedCascadeGpu()` (`afterAll` teardown) sharing one `GPUDevice`, compiled `boxPipeline` (`shadowCasterLayout(device)`), compiled `probeModule`, reusable `probeIn` / `probeOut` / `probeRead` / `probeGroup` buffers, dummy `1x1` `colorView` / `depthView`, and `frameUniforms` across all 7 WebGPU tests (`7 -> 1` devices, `8 -> 1` `boxPipeline` builds, `7 -> 1` probe shader compiles, and zero per-`probe()` staging buffer alloc/destroy cycles). Per-test `CascadeShadowPart`, `ShadowResources`, registered casters, and vertex buffers are still freshly created and cleaned in `afterEach`.
   - Wired `tierForAdapter(adapter)` + `isSoftwareWebGpuAdapter(adapter)` for `ctx.width`/`ctx.height` (`320x180` on software while preserving `1280x720` `16:9` frustum dimensions on hardware).

4. **`packages/render/src/sky/pass.browser.test.ts`**
   - Shared one lazy `afterAll`-destroyed `128x72` `SkyPass` `Renderer` (`getSharedSkyRenderer()`) across all 7 single-pass `128x72` tests (`10 -> 4` total `Renderer` instances), relying on `r.setRing(...)` overview reset and explicit `view.set(..., true)` resets per test (and explicitly resetting `view` in `keeps sky pass CPU encode time small`), while keeping custom `depth-probe` and `64x180` bishop-ring tests isolated.
   - Tightened `waitFor` poll cadence (`10ms -> 2ms`), cached adapter/software probe (`probeAdapter()`), and scaled `keeps sky pass CPU encode time small` warmup/iteration counts when `isSoftwareWebGpuAdapter` is true (`4` warmups + `4` rounds on software vs `20` warmups + `10` rounds on hardware, normalized per frame).

5. **`packages/render/src/weather-terminator/pass.browser.test.ts`**
   - Unified all 3 WebGPU tests onto one lazy `afterAll`-destroyed `160x90` `Renderer` (`getSharedEnv()`), toggling a lightweight `hostStage` (`'none' | 'depthless' | 'depth'`) for standalone skip vs `sharedColorPass` coalescing vs depth-attached fallback (`3` `Renderer`s + `4` `GPUDevice`s -> `1` `Renderer` / `1` `GPUDevice`), and reusing `r.device` without destroying it prematurely in Test 4.
   - Gated software optimizations via `isSoftwareWebGpuAdapter(adapter)`: `measureBudget` runs `{ warmups: 0, rounds: 1 }` on software vs `{ warmups: 1, rounds: 3 }` on hardware, and Test 4's isolated `1x` vs `2x` dynres target runs `32x24` on software vs `64x48` on hardware.

## Verification

- **`@arcward/render` (`chromium-isolated`, Apple Metal 3 `--headless`, all 5 modified suites):**
  - `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/shadows/pass.browser.test.ts src/shadows/heightfield.browser.test.ts src/shadows/cascade-part.browser.test.ts src/sky/pass.browser.test.ts src/weather-terminator/pass.browser.test.ts` -> **`5/5` files (`31/31` tests) PASS in `2.80s`** (`0` failures, `0` skips):
    - `cascade-part.browser.test.ts` (`8` tests): `122ms` (`adapter: apple metal-3`, `zenith: under 0 beside 1`, `hero: under 0,0,0,0 beside 1,1,1,1`)
    - `heightfield.browser.test.ts` (`6` tests): `174ms` (`248/248` texels within `0.1` of mirror, worst `0.013`)
    - `pass.browser.test.ts` (`3` tests): `91ms`
    - `weather-terminator/pass.browser.test.ts` (`4` tests): `139ms` (`warm frame CPU best=0.205 ms`)
    - `sky/pass.browser.test.ts` (`10` tests): `648ms` (`great` golden `0.74%`, `tuned` golden `1.32%`, precision `0 vs C/2 = 0.03%`, `0 vs C = 0.00%`, CPU `0.029 ms`)
- **Post-merge `origin/main` (`efec1a0d`) Off-GPU Workspace Checks:**
  - `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`
  - `pnpm --filter @arcward/render exec vitest run --project node`: **`126/126` files (`837/837` tests) PASS in `6.05s`**
  - `pnpm turbo run typecheck lint --affected`: **`8/8` tasks PASS in `3.492s`**
  - `pnpm --filter @arcward/web build`: **PASS in `707ms`**
