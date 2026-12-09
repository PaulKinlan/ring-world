# 2026-12-09 — `fix-1596-underground-caves-guards` (`UndergroundCavesPass` WGSL divisor/bounds guards, partial-`targets` fallback & standalone `beginRenderPass` view cleanup)

**Tool / Model:** Antigravity (Gemini 4 Neon)  
**Issue:** #1596  
**Branch:** `antigravity/fix-1596-underground-caves-guards`

## What changed

1. **WGSL divisor, projection & depth-dimension guards (`packages/render/src/underground-caves/underground-caves.wgsl`):**
   - Clamped `boxXY = max(cave.box.x, 1e-4)` and `boxZ = max(cave.box.y, 1e-4)` before drift divisions.
   - Tightened `centerClip.w <= 1e-6` (from `<= 0.0`) to avoid `1.0 / centerClip.w` overflow to `Infinity`.
   - Guarded `textureLoad(depthTex, ...)` with `if (depthDims.x > 0 && depthDims.y > 0)` in `vs` and `if (dims.x <= 0 || dims.y <= 0) { return vec4<f32>(0.0); }` in `fs`.
2. **Coalesced partial-`targets` fallback & standalone view cleanup (`packages/render/src/underground-caves/pass.ts`):**
   - Switched coalesced `sharedColorPass` viewport/scissor resolution to `targets?.internalWidth ?? ctx.width` / `targets?.internalHeight ?? ctx.height`.
   - Moved `#colorAttachment.view = ctx.colorView` and `ctx.encoder.beginRenderPass(this.#passDesc)` inside `try/finally` (`rp?.end()` + unconditional `#colorAttachment.view = undefined`).
3. **Regression tests (`packages/render/src/underground-caves/pass.test.ts`):** Added coverage for partial-`targets` fallback, `beginRenderPass` throw view cleanup, and all WGSL guards.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/render typecheck`: PASS
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/render lint`: PASS (`434` files, `0` issues)
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/render exec vitest run --project node src/underground-caves/`: PASS (`2/2` files, `7/7` tests)
- `/Users/paulkinlan/Library/pnpm/bin/pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/underground-caves/pass.browser.test.ts`: PASS (`1/1` file, `3/3` tests, `warm frame CPU best = 0.125 ms` vs `0.5 ms` budget, `0` WebGPU errors)
