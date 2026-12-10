# 2026-12-10 — M2/M3/M6 Core Temporal Resolve (TAA) Render Pass Polish (`packages/render/src/resolve/**`)

- **Agent:** Antigravity (`gemini-4-neon`), `bank-lip`
- **Branch:** `antigravity/feat-render-resolve-polish`

## What changed

1. **Hardware `shader-f16` bounded blend math + `f32` fallback & race-free `usingF16` (`packages/render/src/resolve/resolve.wgsl`, `pass.ts`):**
   - Exported `RESOLVE_MAX_RADIANCE = 60_000`, `buildResolveWgsl(useShaderF16)`, `buildResolveComputeWgsl(useShaderF16)`, `RESOLVE_F16_WGSL`, and `RESOLVE_COMPUTE_F16_WGSL`, plus prebuilt `RESOLVE_COMPUTE_MOTION_F16_WGSL`.
   - Scoped `alias hf = f16; alias hvec3 = vec3<f16>;` strictly to bounded `[0, 1]` blend scalars (`alphaSample`, `alpha`, `trust`, `fromSample`) and bounded working-space (`[-4, 8]`) blend math in `resolvePrepare` / `resolveFinalize`, keeping all camera reprojection matrices, depth dilation, cubic history coordinates, exposure scaling (`toWorkFast`/`fromWork`), and variance moments (`m1`, `m2`, `sigma`) strictly `f32`.
   - Exposed `get usingF16(): boolean` assigned strictly after `#initGen` cancellation checks and reset to `false` in `destroy()`.
2. **Explicit `NaN`-safe `sane()` & history weight guard (`packages/render/src/resolve/resolve.wgsl`):**
   - Updated `sane(c)` to reject `NaN` and negative values explicitly (`select(vec3<f32>(0.0), c, c >= vec3<f32>(0.0))`) before capping to `MAX_RADIANCE`, and guarded history alpha (`h.a >= 0.0 && h.a <= 1.0`) so a corrupted history texel never poisons accumulation.
3. **Render-pass fallback 5-arg `applySharedColorViewport` & nested `try / finally` view cleanup (`packages/render/src/resolve/pass.ts`):**
   - Added 5-arg `applySharedColorViewport(pass, outW, outH, ctx.width, ctx.height)` on the render-pass fallback and wrapped `pass?.end()` in nested `try / finally` so `#color.view` is cleared even if `pass.end()` throws on device loss.
4. **Tracked async specialized compute pipelines & transient rejection retry (`packages/render/src/resolve/pass.ts`):**
   - Fixed `#csPending[k]` never clearing on settle/reject so transient `createComputePipelineAsync` failures can retry cleanly; added `#csPromises`, `get pendingSpecializedPipelineCount(): number`, and `async waitForPendingPipelines(): Promise<void>`.
5. **Pass-level WCAG `reducedMotion` & safe numeric WebGPU bitflags (`packages/render/src/resolve/pass.ts`):**
   - Added `ResolveOptions.reducedMotion`, `get reducedMotion(): boolean`, and `setReducedMotion(enabled)` (suppresses sub-pixel jitter in `frameHooks.jitter`, clamps extra sharpening lobes `p[0]` to `0`, and calls `resetHistory()` on toggle).
   - Added safe numeric WebGPU bitflag fallbacks (`GPU_STAGE_*`, `GPU_BUF_*`, `GPU_TEX_*`).

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/render/src/resolve/`: **13 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/resolve/` — `jitter.test.ts`, `reproject.test.ts`, `pass.test.ts`, `dynres.test.ts`): **4/4 files, 53/53 PASS (`6.17 s`)**
- `@arcward/render` real Apple Metal 3 WebGPU (`--project chromium-isolated src/resolve/` — `pass.browser.test.ts`, `rebase.browser.test.ts`): **2/2 files, 16/16 PASS (`7.50 s`, `0` GPU validation errors; `usingF16 === true`, `RESOLVE_F16_WGSL` & `RESOLVE_COMPUTE_F16_WGSL` compiled cleanly, `waitForPendingPipelines() -> 0`, `reducedMotion` verified, moving camera `0.94x` vs `1.19x` plain, star disc `150.5` finite)**
