# Log: Fix post-merge blockers in banner-clouds, sea-smoke, lunar-moonbow, thermal-eagles & cirrus-wisps (`Closes #3190`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`render-terrain`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/fix-3190-banner-seasmoke-moonbow-eagles-cirrus` (base `9e864271`)
- **Issue:** `#3190` (post-merge follow-up for `#3083`, `#3091`, `#3092`, `#3097`, `#3101`)

## What was fixed

1. **`packages/render/src/banner-clouds/` (`placement.ts`, `pass.ts`, `pass.test.ts`, `pass.browser.test.ts`)**
   - Eliminated per-frame heap allocations in `placement.ts`: added `resolveBannerWindInto` mutating `cache.wind`, replaced `ringKey` template interpolation with scalar `BannerCloudsCellCache.syncParams`, cached custom `Int16Array` radius offsets via `getOffsets`, and mutated pre-allocated `cache.result` via `writeBannerCloudsResult` across all return paths.
   - Removed `lastEncodeCpuMs` and all 5 `performance.now()` calls inside `pass.ts` `encode()`, added `!ctx.frameUniforms` guard, upgraded coalesced `applySharedColorViewport` to 5-arg dynres coordinates, added 5-arg `applySharedColorViewport` inside standalone `beginRenderPass` `try`, and cleared attachment views in `destroy()`.
   - Added standalone `960x540` `setViewport`/`setScissorRect` + `cache.result` identity assertions in `pass.test.ts`, and migrated `pass.browser.test.ts` to `@arcward/perfkit` `measureBudget`.

2. **`packages/render/src/sea-smoke/` (`placement.ts`, `pass.ts`, `pass.test.ts`)**
   - Eliminated per-frame heap allocations in `placement.ts`: added pre-allocated `syncStats` and `result` (`writeSeaSmokeResult`) onto `SeaSmokeCellCache` so `sync()` and `packSeaSmokeInto()` perform 0 object allocations on warm and skip paths.
   - Cleared cached color/depth views in `pass.ts` `destroy()` and verified standalone `640x360` viewport setup + `cache.result` reuse in `pass.test.ts`.

3. **`packages/render/src/lunar-moonbow/` (`model.ts`, `pass.ts`, `pass.test.ts`, `pass.browser.test.ts`)**
   - Eliminated per-frame `{ mode, bandPairs }` allocation inside `packLunarMoonbowInto` in `model.ts` by computing scalar `isCappedCylinder(ring)` and `windowBandPairCount(ring)` while writing pre-allocated `scratch.result`.
   - Removed `lastEncodeCpuMs` and all 6 `performance.now()` calls inside `pass.ts` `encode()`, upgraded coalesced and standalone `beginRenderPass` paths to 5-arg `applySharedColorViewport`, and wrapped `rp?.end()` inside nested `try / finally` view cleanup.
   - Verified standalone `960x540` `setViewport` in `pass.test.ts` and migrated `pass.browser.test.ts` to `@arcward/perfkit` `measureBudget`.

4. **`packages/render/src/thermal-eagles/` (`placement.ts`, `pass.ts`, `pass.test.ts`)**
   - Removed `ringCacheKey(ring)` array/join and per-frame result object allocations in `placement.ts`, replacing them with scalar ring fingerprint fields and pre-allocated `scratch.result` (`writeThermalEaglesResult`).
   - Pre-allocated `#colorAttachment`, `#depthAttachment`, and `#passDesc` in `pass.ts`, guarded `shared?.encoder && shared.hasDepth` and `!ctx?.view || !ctx.colorView || !ctx.depthView || !ctx.frameUniforms || !ctx.encoder`, upgraded standalone `beginRenderPass(this.#passDesc)` to 5-arg `applySharedColorViewport` inside nested `try / finally`, and cleared cached views in `destroy()`.
   - Added `scratch.result` reuse and standalone `640x360` viewport verification in `pass.test.ts`.

5. **`packages/render/src/cirrus-wisps/` (`cirrus-wisps.wgsl`, `model.ts`, `pass.ts`, `pass.test.ts`, `pass.browser.test.ts`)**
   - Scrubbed `#8544` header wording in `cirrus-wisps.wgsl` and `pass.ts` (`Open rings`).
   - Removed `makeSkyCameraSetup()` call in `model.ts` (inlined scalar cylinder ratios) and pre-allocated `scratch.result` (`writeCirrusWispsResult`) across all return paths.
   - Removed `lastEncodeCpuMs` and all 6 `performance.now()` calls inside `pass.ts` `encode()`, added `!ctx.frameUniforms`, upgraded coalesced and standalone `beginRenderPass` paths to 5-arg `applySharedColorViewport`, and wrapped `rp?.end()` inside nested `try / finally`.
   - Verified `scratch.result` reuse and standalone `960x540` `setViewport`/`setScissorRect` in `pass.test.ts`, and migrated `pass.browser.test.ts` to `@arcward/perfkit` `measureBudget`.

## Verification & measurements

- **Metal 3 `chromium-isolated --no-file-parallelism` (`f16=true, sw=false`, `6/6` files, `13/13` tests in `3.34s`):**
  - `thermal-eagles/pass.browser.test.ts`: `3/3` PASS (`drawn=96, calls=1: p50=0.0271 ms p95=2.2733 ms (n=16)`)
  - `sea-smoke/pass.browser.test.ts`: `2/2` PASS (`drawn=64, calls=1: p50 = 0.0405 ms, p95 = 0.0719 ms (n=6)`)
  - `banner-clouds/pass.browser.test.ts`: `2/2` PASS (`raw=0.0900 ms, norm=0.0900 ms, factor=1.00, cacheHit=true, probes=0`)
  - `cirrus-wisps/pass.browser.test.ts`: `2/2` PASS (`raw=0.0800 ms, norm=0.0800 ms, factor=1.00`)
  - `lunar-moonbow/pass.browser.test.ts`: `3/3` PASS (`coalesced=true, raw=0.1200 ms, norm=0.1200 ms, factor=1.00`)
  - `wgsl/wgsl-compile.browser.test.ts`: `1/1` PASS
- **Off-GPU checks:**
  - Biome (`23` code files + log): `0` errors
  - `@arcward/render tsc --noEmit`: `0` errors
  - Node unit suite (`5/5` files, `27/27` tests): `sea-smoke` `4/4` (`0.0152 ms`), `lunar-moonbow` `5/5` (`0.0031 ms`), `cirrus-wisps` `6/6` (`0.02242 ms`), `banner-clouds` `6/6` (`0.04075 ms`), `thermal-eagles` `6/6` (`0.0315 ms`)
  - `node tools/check/src/cli.ts`: PASS (`16/16`)
  - `@arcward/web` Vite production build: PASS (`1863 modules transformed`, `1.04s`)
