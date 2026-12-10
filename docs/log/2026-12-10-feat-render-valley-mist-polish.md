# 2026-12-10 — Valley Mist Polish (`?flags=valley-mist`, order 302)

**Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)  
**Branch:** `antigravity/feat-render-valley-mist-polish`  
**Scope:** `packages/render/src/valley-mist/**` + this log file (strictly disjoint, zero `packages/core`, `packages/render/src/index.ts`, or `apps/` edits).

## What changed

1. **Hardware `shader-f16` (`vmf16`/`vmvec3`) with `f32` fallback (`pass.ts`, `valley-mist.wgsl`, `types.ts`):**
   - Exported `VALLEY_MIST_HDR_CAP = 0.92`, `buildValleyMistShaderWgsl(useF16)`, `VALLEY_MIST_SHADER_WGSL`, and `VALLEY_MIST_SHADER_F16_WGSL`.
   - Detects `device.features?.has('shader-f16')` in `init()`, tracks `usingF16` getter & `lastUsedF16` field (reset cleanly in `destroy()`), switches WebGPU stage/usage flags to safe numeric constants (no DOM global dependency), and runs Mie forward-sun + cool-ambient color mixing, HDR clamping, and premultiplied alpha scaling in `vmf16`/`vmvec3` while keeping reversed-Z unprojection, depth/distance/ring-curvature, analytical optical-depth integration, and `vmFbm2` coordinates strictly in `f32`.
2. **Hue-preserving HDR cap (`valley-mist.wgsl`):**
   - Replaced channel-clipping `min(forwardSun + coolAmbient, vec3<f32>(0.92))` with hue-preserving `vmClampHdr(rgb: vmvec3)` (`VM_HDR_CAP = 0.92`).
   - Zero `pow()`, zero screen-space derivatives, zero `meta:` fields, and strictly ordered `smoothstep(lo < hi)` bounds verified by regex test.
3. **O'Neill Option B glass window strip honesty (`model.ts`, `pass.ts`):**
   - Exported `isValleyMistOnOneillWindow(ring, pos)` using multi-tile `absS(pos)` + `floorMod` + `isOneillWindowStrip` (`windowBandPairCount(ring) > 0` covering even `6` and odd `3` -> `3L+3W`).
   - Added backwards-compatible optional `camPos` parameter to `shouldSkipValleyMist` and wired `ctx.view` in `pass.ts`, skipping river-basin valley mist over structural Glass Window Strips while preserving mist over vegetated Land Strips, Option A, and Open Rings.
4. **Standalone 5-arg `applySharedColorViewport`, nested `try/finally` view cleanup, and `#3014` browser-test determinism (`pass.ts`, `pass.browser.test.ts`):**
   - Added 5-arg `applySharedColorViewport(rp, ctx.targets?.internalWidth, ctx.targets?.internalHeight, ctx.width, ctx.height)` on standalone `beginRenderPass` and wrapped `rp?.end()` in nested `try/finally` so `#colorAttachment.view` is always cleared even if `rp.end()` throws.
   - Added `await terrainPass.waitForPendingPipelines()` before the exact `0`-byte `reducedMotion` capture in `pass.browser.test.ts` to prevent `#3014` mid-test `TerrainPass` specialized pipeline swaps, plus `device.pushErrorScope('validation') === null` and `isSoftwareWebGpuAdapter`-guarded `1080p high` budget assertion.

## Verification & measurements

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `biome check packages/render/src/valley-mist`: **5 files, 0 issues**
- `pnpm --filter @arcward/render exec tsc --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/valley-mist/pass.test.ts`, `src/frame/passes.test.ts`): **2/2 files, 7/7 PASS (`CPU pack = 149 ns/frame`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/valley-mist/pass.browser.test.ts`):
  - **2/2 PASS (`362 ms`)**, `device.pushErrorScope('validation') === null`, `fatals = []`.
  - `valleyDelta = 8.81`, `peakDelta = 0.00`, `skyDelta = 0.00`, exact `0`-byte `reducedMotion` freeze across `+60 s`.
  - `1080p high` warm encode (`isSoftwareWebGpuAdapter`-guarded): `cpuP50 = 0.0050 ms`, `f16 = true`, `sw = false`.
