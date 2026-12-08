# 2026-12-08 — Fix #788 (`render/resolve` compute-path lifecycle, allocation, dimension, and WGSL bounds guards)

**Tool / model:** `[antigravity gemini-4-neon]` (swarm worker `@water-border`)  
**Issue:** Closes #788  
**Branch:** `antigravity/fix-788-resolve-compute-guards`

## What changed

Strictly scoped to `packages/render/src/resolve/{pass.ts,resolve.wgsl,resolve-compute.wgsl,pass.test.ts}` + this log:

1. **`pass.ts` (`init()`):** Added an early `gen !== this.#initGen` cancellation check right after the render pipeline `await` (skipping compute pipeline compilation when cancelled mid-init), and wrapped all post-await assignments and GPU resource allocations (`#sampler`, `#paramsBuffer`, `#blank`, `writeTexture`, `#blankView`) inside `try { ... } catch (err) { this.destroy(); throw err; }` so a partial OOM cannot leak `#paramsBuffer`.
2. **`pass.ts` (`encode()`):** Pre-allocated `readonly #csDesc: GPUComputePassDescriptor = { label: 'resolve' }` to eliminate per-frame descriptor allocation in `beginComputePass(this.#csDesc)`, and hardened `useCompute` to require finite positive `ctx.width`/`ctx.height` and `targets.internalWidth`/`targets.internalHeight` within `[1, outW]` / `[1, outH]`.
3. **`resolve-compute.wgsl`:** Guarded `inDim` (`>= 1`) and `csUpscale` `inSize` (`>= 1.0`), and clamped all `wgTile[240]` indices (`xm/xc/xp`, `ym/yc/yp`, `ix0/ix1`, `iy0/iy1`) to `[0, max(tileSpan - 1, 0)]` so workgroup shared-memory reads are strictly bounds-safe in WGSL.
4. **`resolve.wgsl` (`sampleHistory`):** Floored `w12` and `wsum` divisors with `max(..., 1e-5)`.
5. **`pass.test.ts`:** Added unit tests covering partial-init OOM buffer cleanup, mid-init cancellation skipping `createComputePipelineAsync`, `#csDesc` reuse across frames, and render fallback on `<= 0` or oversized `internalWidth`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `biome check packages/render/src/resolve`: PASS
- `tsc --noEmit -p packages/render/tsconfig.json`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/resolve/`: **4/4** files, **48/48** tests PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/resolve/pass.browser.test.ts src/resolve/rebase.browser.test.ts`: **2/2** files, **15/15** Chromium WebGPU tests PASS
