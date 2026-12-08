# Session Log — 2026-12-08 (`fix-847-horizon-skirt-oom`)

**Tool / Model:** `antigravity` / `hydrogen-l-tf-xhigh`  
**Issue:** `Closes #847` (`found` bug)  
**Branch:** `antigravity/fix-847-horizon-skirt-oom`

## Root Cause & Changes
1. **`packages/render/src/horizon-skirt/pass.ts`:**
   - `init`: wrapped pipeline, `#uniformBuffer`, and `#sampler` allocation in `try / catch` calling `this.destroy()` on failure so partial buffers do not leak.
   - `uploadOverview`: on resize, allocate replacement `#albedoTex`, `#heightsTex`, and both views before mutating fields or destroying prior `#albedoTex` / `#heightsTex`; destroy `nextHeightsTex?.destroy()` + `nextAlbedoTex.destroy()` if height texture or view creation throws so no new texture leaks and prior textures/views remain consistent.
2. **`packages/render/src/horizon-skirt/pass.test.ts`:**
   - Added mock-`GPUDevice` tests verifying `#uniformBuffer` cleanup on partial `init()` failure and atomic cleanup/preservation on resized `uploadOverview()` OOM.

## Checks
- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render exec vitest run --project node src/horizon-skirt/`: `2 passed (2)` files, `5 passed (5)` tests in `239 ms`.
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated --reporter=verbose src/horizon-skirt/pass.browser.test.ts`: `1 passed (1)` file, `2 passed (2)` tests (`1 ms`, `12 ms`, `encodeMedianMs=0.010`, `1.13 s` total, WebGPU).
- `TURBO_SCM_BASE=origin/main pnpm turbo run typecheck lint --affected`: `4 successful, 4 total` (`1.124 s`, `biome check` `0` errors across `324` render files).

