# 2026-12-10 — M3/M6 Volumetric Cloud Deck & High-Altitude Silver-Lining Polish (`?flags=render-clouds`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-clouds-silver-lining-polish`
- **Owned Scope:** `packages/render/src/clouds/**` + this log file (zero edits to `packages/core`, `packages/render/src/index.ts`, or `apps/`).

## What Changed

1. **Hardware `shader-f16` (`f32` Fallback) & `usingF16` (`packages/render/src/clouds/pass.ts`):**
   - Added `buildCloudMarchWgsl(useF16)` / `buildCloudCompositeWgsl(useF16)` and exported `CLOUD_MARCH_F16_WGSL`, `CLOUD_COMPOSITE_F16_WGSL`, and `CLOUD_HDR_CAP = 6.0`.
   - `CloudsPass.init()` detects `device.features?.has('shader-f16') === true` and selects the `f16` march and composite WGSL variants while keeping all great-ring coordinates, shell intersections, depth loads, and optical depths strictly `f32`.
   - Added `pass.usingF16` getter (reset cleanly to `false` in `destroy()`).
2. **Power-Free Forward-Scatter Silver-Lining Crest Highlight & Hue-Preserving HDR Cap (`packages/render/src/clouds/pass.ts`):**
   - Added `cloudSilverLining(mu, hf, edgeDensity, lightTr)` inside the sunlit scattering block (reusing `lightTr = exp2(sOdL2)`): power-free quartic forward-scatter lobe (`fwd = smoothstep(0.62, 0.985, mu); fwd2 = fwd * fwd; fwdLobe = fwd2 * fwd2`), upper-billow crest boost (`smoothstep(0.22, 0.92, hf)`), and thin-rim mask (`smoothstep(0.02, 0.28, edgeDensity) * (1 - smoothstep(0.32, 0.92, edgeDensity))`). Zero `pow()`, zero derivatives, strictly ordered `smoothstep(lo < hi)`, drops to `0` away from the star, deep in shadow, and at night.
   - Added hue-preserving `clampCloudHdr(rgb)` (`CLOUD_HDR_CAP = 6.0`) on both quarter-res march output and full-res composite output paths, with pre-cast clamping to `65000.0` so `f16` cannot overflow to `Inf`.
3. **Pass-Level `reducedMotion` Drift & Jitter Freeze (`packages/render/src/clouds/pass.ts`):**
   - Added `CloudsPassOptions.reducedMotion?: boolean`, `pass.reducedMotion` getter, and `pass.setReducedMotion(reduced)`.
   - When active, latches `windTimeS` and `sunTimeS`, disables temporal step jitter (`u[54] = 0`, `u[51] = 0`) and multi-frame history drift (`u[48] = 1`), and preserves exact `0`-px output across advancing `ctx.timeS`. Disabling `reducedMotion` clears latched timestamps and resets history cleanly.
4. **Coalesced & Standalone `applySharedColorViewport` + Nested `try / finally` (`packages/render/src/clouds/pass.ts`):**
   - Wired 5-arg `applySharedColorViewport(compPass, ctx.targets?.internalWidth, ctx.targets?.internalHeight, ctx.width, ctx.height)` on both coalesced `sharedColorPass` and standalone `beginRenderPass` branches, skipping redundant scissor calls when `scissorH === fullH`, and wrapped standalone `compPass?.end()` in nested `try / finally` so `#colorAttachment.view` is always cleared even if `end()` throws.
5. **Tracked Async Specialized Pipeline Compilation (`packages/render/src/clouds/pass.ts`):**
   - Tracked in-flight specialized `createComputePipelineAsync` / `createRenderPipelineAsync` promises in `#pendingSpecPromises`, exposing `pass.pendingSpecializedPipelineCount` and `await pass.waitForPendingPipelines()` (cleared in `destroy()`).
6. **Unit & Real Apple Metal 3 WebGPU Tests (`lifecycle.test.ts`, `model.test.ts`, `pass.browser.test.ts`):**
   - Added unit coverage for `CLOUD_HDR_CAP`, zero `pow()`/derivatives, ordered `smoothstep(lo < hi)`, `shader-f16` selection & `destroy()` reset, `reducedMotion` freeze/unfreeze, standalone 5-arg viewport & `end()`-throw view cleanup, and `pendingSpecializedPipelineCount` / `waitForPendingPipelines()`.
   - Added an `isSoftwareWebGpuAdapter`-guarded real WebGPU test verifying `CLOUD_MARCH_F16_WGSL` & `CLOUD_COMPOSITE_F16_WGSL` compilation, `usingF16`, forward-scatter silver-lining radiance `<= CLOUD_HDR_CAP`, exact `0`-px `reducedMotion` freeze across `+60 s`, `waitForPendingPipelines()`, and steady-state encode budget.

## Verification & Measurements

- `pnpm exec biome check packages/render/src/clouds/`: **12 files, 0 issues**
- `pnpm exec tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS** (incl. `wgsl`, `perf-now`, `test-hygiene`, `pr-quality-guards`)
- `pnpm --filter @arcward/render exec vitest run --project node src/clouds/ src/frame/passes.test.ts`: **5/5 files, 45/45 PASS**
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/clouds/pass.browser.test.ts` (real Apple Metal 3): **1/1 file, 6/6 PASS (`1,599 ms`, `0` WebGPU validation errors)**
  - Legacy benchmark: `shadowRelErr=0.17%`, `encodeMs=0.030 ms` (`factor=1.00x`)
  - Silver-lining polish test: `f16=true`, `sw=false`, `maxChan=5.371` (`<= 6.0`), `frozenDiffs=0` across `+60 s`, `encodeMs=0.060 ms`
