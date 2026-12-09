# 2026-12-09: Fix `#3000` Non-PoT Coarse-LOD Wrap in Mesa/Basalt (`#2941`) & Zero-Alloc/Viewport in Noctilucent Clouds (`#2932`)

- **Author:** Antigravity (`gemini-flash-next`)
- **Branch:** `antigravity/fix-3000-mesa-basalt-and-noctilucent-clouds` (`Closes #3000`)

## Summary of Changes

1. **Worldgen non-PoT `tilesAround0` coarse-LOD wrap (`#2941`):**
   - `packages/worldgen/src/generators/basalt-columns-v1.ts`: changed `wrappedTs` computation in `basaltGenerateTile` to `ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts` so non-PoT compact cylinders (`islandThree`, `tilesAround0 = 320`, `level = 7`, `step = 128`) do not truncate `tilesAround0 / step` and mis-wrap coarse tiles.
   - `packages/worldgen/src/generators/mesa-buttes-v1.ts`: applied identical `ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts` fix in `mesaGenerateTile`.
   - `packages/worldgen/src/generators/mesa-basalt.test.ts`: added `islandThree` `level: 7, ts: 2` tile-vs-pointwise `heightAt(..., octavesForLevel(7))` parity checks for both `mesa-buttes-v1` and `basalt-columns-v1`.
2. **Noctilucent Clouds per-frame allocs & standalone viewport (`#2932`):**
   - `packages/render/src/noctilucent-clouds/model.ts`: added optional caller-owned `outResult` parameter (`setPackResult`) to `packNoctilucentCloudsInto` so hot callers avoid allocating `{ skipReason, strength }` tuples every frame while preserving backward compatibility for standalone callers.
   - `packages/render/src/noctilucent-clouds/pass.ts`: pre-allocated `#packInput` and `#packResult` scratch objects reused inside `encode()` (clearing `#packInput.ring` and `#packInput.view` after packing), and added 5-arg `applySharedColorViewport(pass, ctx.targets?.internalWidth, ctx.targets?.internalHeight, ctx.width, ctx.height)` on the standalone `beginRenderPass` fallback path (reusing `#passDesc` inside nested `try/finally`).
   - `packages/render/src/noctilucent-clouds/pass.test.ts` & `pass.browser.test.ts`: added unit assertions for standalone `setViewport`/`setScissorRect` under HiFi-TAA internal dimensions and caller `outResult` identity reuse, plus a Metal 3 standalone `beginRenderPass` validation test.

## Verification

- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/noctilucent-clouds/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: `2/2` files, `3/3` tests passed in `3.34s` (`f16=true, sw=false, calls=1: p50 = 0.0540 ms, p95 = 0.2566 ms`, standalone `beginRenderPass` validation error-free)
- `pnpm exec biome check` on touched files: passed
- `pnpm --filter @arcward/worldgen exec tsc --noEmit`: passed
- `pnpm --filter @arcward/render exec tsc --noEmit`: passed
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/generators/mesa-basalt.test.ts`: `1/1` file, `3/3` tests passed (`mesa-buttes-v1 L0 tile: 9.31 ms`, `basalt-columns-v1 L0 tile: 8.23 ms`)
- `pnpm --filter @arcward/render exec vitest run --project node src/noctilucent-clouds/`: `1/1` file, `5/5` tests passed
- `node tools/check/src/cli.ts`: passed (`16/16`)
- `pnpm --filter @arcward/web build`: `1,740` modules, `1.37s`
