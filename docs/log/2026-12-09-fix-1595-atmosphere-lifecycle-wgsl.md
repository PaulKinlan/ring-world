# 2026-12-09 — `fix(render/atmosphere)` (#1595)

- **Tool / Model:** Antigravity (`gemini-4-neon`, `@water-border`)
- **Issue:** #1595
- **Branch:** `antigravity/fix-1595-atmosphere-lifecycle-wgsl`
- **Owned files:** `packages/render/src/atmosphere/{atmosphere.wgsl,pass.ts,pass.test.ts}`, `docs/log/2026-12-09-fix-1595-atmosphere-lifecycle-wgsl.md`

## What changed

1. **Concurrent 8-pipeline `init()` before VRAM allocation (`packages/render/src/atmosphere/pass.ts`):**
   - Compiled `lutPipeline`, `blendPipeline`, and all 6 `PRECOMPILED_ATMOS_KEYS` screen pipelines concurrently in a single `Promise.all` (with synchronous fallback when `createRenderPipelineAsync` is absent) *before* allocating the 4 `rgba16float` LUT textures, 3 uniform buffers, and sampler.
   - Checked `#initToken` before allocating VRAM, staged local texture/buffer handles with full `catch` cleanup on partial allocation failure, committed atomically to `this.#*`, and removed 4 unused private fields (`#lutLayout`, `#blendLayout`, `#transmittanceView`, `#warmDeltaView`).
2. **Skip LUT rebuilds on vacuum/degenerate rings & commit dirty state after draw (`packages/render/src/atmosphere/pass.ts`):**
   - Deferred `#rebuildLutsIfNeeded()` until after the vacuum/degenerate ring guard (`radiusM`, `widthM`, `circumferenceM`, `Math.fround(verticalTau)`, `Math.fround(airThicknessM)` all finite and `> 0`) in both `init()` and `encode()`.
   - Updated `#lastLutKey` and cleared `#lutDirty = false` only *after* the LUT render pass completes cleanly inside `try/finally { pass?.end(); }`, so a throw during LUT rebuild never marks corrupt LUTs clean.
3. **Attachment view cleanup on `beginRenderPass` throw (`packages/render/src/atmosphere/pass.ts`):**
   - Wrapped `blendPass` and main `atmosphere` `beginRenderPass` inside `try/finally`, assigning `#color.view` / `#depth.view` inside `try` and clearing both unconditionally in `finally`.
4. **WGSL safety guards (`packages/render/src/atmosphere/atmosphere.wgsl`, `SCATTER_BLEND_WGSL` in `pass.ts`):**
   - Guarded singular `abs(clip1.w) > 1e-12` in `vs` (`safeW = select(1.0, clip1.w, validW)`).
   - Clamped `textureLoad(depthTex, ...)` and `SCATTER_BLEND_WGSL` `textureLoad(dayTex/warmTex, ...)` coordinates against `max(textureDimensions(..., 0) - 1, 0)` with `dims.x <= 0 || dims.y <= 0` early returns.
   - Guarded `1.0 / max(airThicknessM, 1e-6)`, `wallDist / max(absDy, 1e-12)`, and `atan2(phiY, phiX)` when `phiX * phiX + phiY * phiY <= 1e-24`.
5. **Regression tests (`packages/render/src/atmosphere/pass.test.ts`):**
   - Verified concurrent 8-pipeline launch with zero VRAM allocation on cancelled init, full local resource destruction on mid-allocation throw, zero LUT rebuilds on vacuum/degenerate rings, LUT retry after a failed draw, view cleanup when `beginRenderPass` throws, and all WGSL guards.

## Checks & measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS (`0` errors)
- `pnpm --filter @arcward/render exec biome check .`: PASS (`434` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/atmosphere/`: **2/2 files, 15/15 tests PASS** (`905 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/atmosphere/pass.browser.test.ts`: **1/1 file, 7/7 tests PASS** (`1.51 s`, `golden src/atmosphere/__golden__/atmos-seam-128x72.json: 0.00% pixels differ`, `0` WebGPU validation errors)
