# Session log — GroundCoverPass Reversed-Z Hi-Z Conservative Occlusion Culling (`#5376`, `#5374`, Prototype #2C)

- **Date:** 2026-12-12
- **Agent:** Antigravity (`render-post`)
- **Branch:** `antigravity/feat-5376-groundcover-hiz-cull`

## What was implemented

1. **Hi-Z Occlusion Helpers & WGSL Composition (`packages/render/src/groundcover/hiz-cull.ts`):**
   - Created [`packages/render/src/groundcover/hiz-cull.ts`](../../packages/render/src/groundcover/hiz-cull.ts) (`282 <= 600` LOC) composing `HIZ_OCCLUSION_WGSL` (`isAabbOccludedByHiZ`) into `scatter.wgsl` across all 4 variants (`f32`/`f16` × barrier/`subgroups`), plus `createFallbackHiZTexture` (`1x1` `r32float` `0.0` far/sky fallback), ring-curved conservative bounds (`computeGroundCoverCamRelCenter`, `computeGroundCoverClumpAabb`, `computeGroundCoverRockAabb`), `packGroundCoverHiZConfig`, and `readGroundCoverInstanceCounts`.
   - Extracted rock shader builders (`buildGroundCoverRockShaderWgsl`, `buildGroundCoverRockPrepassShaderWgsl`) from `pass.ts` with full re-exports so `pass.ts` remains cleanly below its `2,284`-line cap (`2,281` LOC).

2. **Conservative Scatter Occlusion Culling (`scatter.wgsl`, `groundcover.wgsl`, `pass.ts`):**
   - Added `hizConfig: vec4<f32>` (`x`: mode `0=off | 1=viewProj | 2=prevViewProj`, `y`: `mip0W`, `z`: `mip0H`, `w`: `mipCount`) to `GroundCoverParams` in [`groundcover.wgsl`](../../packages/render/src/groundcover/groundcover.wgsl) and [`scatter.wgsl`](../../packages/render/src/groundcover/scatter.wgsl), plus `@group(0) @binding(10) var hizTex: texture_2d<f32>;`.
   - Shared `ringCamRelPos` curvature helper in [`scatter.wgsl`](../../packages/render/src/groundcover/scatter.wgsl) and added `boxOccludedByHiZ` + `clumpOccludedByHiZ` across rock, grass clump, reed, litter, and floating pollen emission sites — short-circuiting with zero `hizTex` reads when disabled/unbound (`0` baseline drift) and guarding near-plane, invalid `viewProj`, and `prevViewProj` `|ndc| > 0.98` viewport margins.
   - Added `GroundCoverPassOptions.hizCull` / `hizUsePrevViewProj`, `hizCullEnabled`, `setHiZCullEnabled`, `setHiZPyramid`, `readInstanceCounts`, automatic `(ctx.targets as { hizMinView?: GPUTextureView ... }).hizMinView` lookup, and `destroy()` cleanup in [`pass.ts`](../../packages/render/src/groundcover/pass.ts).

3. **Tests:**
   - Pure-Node unit tests: [`packages/render/src/groundcover/hiz-cull.test.ts`](../../packages/render/src/groundcover/hiz-cull.test.ts) (`4/4` tests pass).
   - Real WebGPU browser runtime tests: [`packages/render/src/groundcover/hiz-cull.browser.test.ts`](../../packages/render/src/groundcover/hiz-cull.browser.test.ts) (queued behind `[chromium-slot]`).

## Verification

- `pnpm exec biome check packages/render/src/groundcover/`: **PASS** (`18` files).
- `pnpm --filter @arcward/render exec tsc --noEmit`: **PASS** (`0` errors).
- `node --experimental-strip-types tools/check/src/cli.ts`: **PASS** (`21/21` repo checks).
- `pnpm --filter @arcward/render exec vitest run --project node src/groundcover/`: **PASS** (`6/6` files, `41/41` tests).
- `TURBO_FORCE=true pnpm check --strict --browser=none`: pending run on synced commit before Draft PR.
- Real Metal 3 GPU check (`src/groundcover/hiz-cull.browser.test.ts` + full strict `pnpm check`): queued behind `[chromium-slot]`.
