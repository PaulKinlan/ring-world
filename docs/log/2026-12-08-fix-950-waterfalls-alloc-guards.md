# 2026-12-08 — Fix WaterfallsPass per-frame allocations, non-finite guards, and init() cleanup (#950)

**Tool / model:** Antigravity (`hydrogen-l-tf-high`)  
**Issue:** #950 (`found`, `bug`, `size-S`)  
**Branch:** `antigravity/fix-950-waterfalls-alloc-guards`

## What changed

1. **Zero per-frame heap allocations in `encode()` (`packages/render/src/waterfalls/{cull,mist,pass}.ts`):**
   - Added a single shared allocation-free `writeCylinderCamRelPos(...)` helper in `cull.ts` (mirroring `cylinderCamRelPos`) used by both `cull.ts` and `mist.ts`, removing `[rx, ry, rz]` array allocations per waterfall feature (`cull.ts`), per billboard puff (up to `MAX_MIST_BILLBOARDS = 768` arrays/frame in `fillMistBillboardsInto`), and per hero mist volume (`fillMistVolumesInto`).
   - Added `writeMistVolumeBoundsInto` + reusable `scratchBounds` in `mist.ts` so `fillMistVolumesInto` allocates zero `MistVolumeBounds` objects per frame.
   - Reused `#camState` on `WaterfallsPass` instead of allocating a fresh `WaterfallCameraState` object on every `encode()`.
2. **Non-finite `NaN` guards (`packages/render/src/waterfalls/{cull,pass}.ts`):**
   - Guarded `dischargeM3s` (`Number.isFinite` and `>= 0`), zero `(flowDirS, flowDirU)` vectors in `evaluateWaterfallVisibility`, and `ring.radiusM > 0` / `ring.widthM > 0` in `WaterfallsPass.encode`.
   - Passed sanitized `lightTimeS` (`Number.isFinite(ctx.timeS) ? ctx.timeS : timeS`) into `lightAtInto` inside `#writeUniformParams`, and sanitized `atmosphere.{density,tintRGB}`, `gravityG`, `star.colorRGB`, `scratchLight`, `#look`, and `#rapidsTuning` with `finiteOr`.
3. **Lifecycle / early-return cleanup (`packages/render/src/waterfalls/pass.ts`):**
   - Wrapped the entire `init()` setup (`createBindGroupLayout`, `createShaderModule`, `createRenderPipelineAsync`, and buffers) in `try / catch` calling `this.destroy()` when `this.#initToken === token`, preventing partial `#device`/`#ring` state on pipeline rejection.
   - Reset `#drawnRibbons`, `#drawnVolumes`, `#drawnBillboards`, and `#lastEncodeCpuMs` when `encode()` returns early on missing buffers or bind group.
4. **Tests (`packages/render/src/waterfalls/{cull,pass}.test.ts`):**
   - Added Node regression tests verifying non-finite/negative `dischargeM3s` and zero flow vectors are culled, `writeCylinderCamRelPos` matches `cylinderCamRelPos`, `init()` pipeline rejection cleans up cleanly, non-finite `timeS`/ring/tuning inputs write zero `NaN` floats into GPU buffers, and `widthM <= 0` resets `stats.drawn*` to `0`.

## Checks

- `pnpm --filter @arcward/render test --project node src/waterfalls/` — `5/5` files, `22/22` tests passed (`245 ms`).
- `pnpm --filter @arcward/render test --project node` — `89/89` files, `546/546` tests passed (`3.25 s`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/waterfalls/pass.browser.test.ts` (`apple · metal-3`) — `1/1` file, `5/5` tests passed (`1.56 s`, golden `0.14%` pixel diff).
- `node tools/check/src/cli.ts && pnpm turbo run typecheck lint --affected` — `4/4` tasks passed (`970 ms`).
