# Eliminate per-frame allocations, add GPU OOM rollback, non-finite guards, and post-destroy safety across terrain, groundcover, clouds, prepass, and craft (#977)

- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Date:** 2026-12-08
- **Issue:** #977
- **Branch:** `antigravity/fix-977-render-passes-audit`

## What changed

Focused per-frame allocation, non-finite input, post-`destroy()`, and GPU OOM audit across the final 5 unaudited render passes (`terrain`, `groundcover`, `clouds`, `prepass`, `craft`):

1. **`packages/render/src/terrain/pass.ts` + `pass-lifecycle.test.ts`**
   - Wrapped `TerrainPass.init()` inside `try / catch` (`if (token === this.#initToken) this.destroy(); throw err;`) so sync buffer OOM or async pipeline rejection cleanly destroys `GpuTileCache`, buffers, `SurfaceLibrary`, and shared `ShadowResources` / `AmbientResources` references.
   - Replaced the per-frame closure `(layer, data) => cache.uploadLayer(layer, data)` in `#prepareDraws()` with a prebound `#uploadLayer` field.
   - Guarded `#prepareDraws()` against non-finite / non-positive `ring.circumferenceM`, `ring.widthM`, `origin.{absS,u}`, `view.{ts0,s,u,h,yaw,pitch,fovRad}`, and `width`/`height`, and wrapped `pass.end()` in `try / finally`.
2. **`packages/render/src/groundcover/pass.ts` + `pass.test.ts`**
   - Guarded `ctx.timeS` with `Number.isFinite` in `#dispatchScatter()` so a non-finite `timeS` cannot upload `NaN` wind phases or poison `#prevWindTimeS`.
   - Guarded `cam.h`, `ctx.width`/`ctx.height`, and `#measureSpeedMps()` inputs (`circumferenceM`, `view.{ts0,s,u,h,prev*}`, `nowMs`) against non-finite values, and wrapped `cpass.end()` / `rpass.end()` in `try / finally`.
3. **`packages/render/src/clouds/{pass,shadowmap,noise}.ts` + `model.test.ts`**
   - Eliminated per-frame heap allocations in `CloudsPass`, `CloudShadowMap`, and `CloudNoise` by reusing preallocated `#layerScratch`, `#fallbackVpOut`, `#weatherInputScratch`, `#shadowInputScratch`, `#marchPassDesc`, `#reprojPassDesc`, `#sunScratch`, `#passDesc`, and `#weatherPassDesc` (and removing `#readyResources()` / `#prepareComputeStep()` wrapper objects).
   - Guarded `prepareFrameUniforms()`, `#buildFallbackPrevVp()`, and `#isCloudActive()` / `#prepareShadowStep()` against non-finite `view` coordinates, `timeS`, and non-positive/non-finite `ring.radiusM`.
   - Wrapped `CloudsPass.encode()` shared-pass scissor restoration and owned-pass `end()` (plus march/reproject/weather/shadow compute passes) in `try / finally`.
   - Fixed `CloudShadowMap.#ensure()` to allocate `nextTex` / `nextView` before mutating `#size` or retiring the old texture, and added `try / catch` OOM rollback in `acquireBakedVolumes()`, `CloudNoise` constructor, and `CloudShadowMap` constructor.
4. **`packages/render/src/prepass/pass.ts` + `pass.test.ts`**
   - Added `#destroyed` lifecycle flag so `encode()` after `destroy()` is a strict zero-work no-op and `init()` revives it cleanly.
5. **`packages/render/src/craft/pass.ts`**
   - Wrapped owned render pass `rp.end()` in `try / finally` (`craft/` otherwise audited clean for allocations, OOM, and non-finite guards).

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck`: PASS (`tsc --noEmit`)
- `pnpm --filter @arcward/render run lint`: PASS (`biome check .`, 339 files)
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/ src/groundcover/ src/clouds/ src/prepass/ src/craft/`: 19/19 files, 122/122 tests PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/terrain/pass.browser.test.ts src/groundcover/pass.browser.test.ts src/clouds/pass.browser.test.ts src/craft/pass.browser.test.ts src/frame/hifi.browser.test.ts`: 5/5 files, 32/32 tests PASS
