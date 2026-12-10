# Log: 2026-12-09 — Fix #3062 (`solar-corona`, `ocean-dolphins`, `salt-flats-v1` / `cloud-forest-v1`)

Tool / Model: `[antigravity gemini-flash-next]`

## What was done

1. **`packages/render/src/solar-corona/{model,pass,pass.test}.ts` (`#2981`):**
   - Added `SolarCoronaWeights` and pre-allocated `weights` on `SolarCoronaPackScratch` with `writeSolarCoronaWeightsInto(..., scratch.weights)` while preserving `computeSolarCoronaWeights(sunVisible, airDensity)` for callers; removed the per-frame `{ totality, diamond }` object allocation in `packSolarCoronaUniformsInto`.
   - Updated coalesced `applySharedColorViewport` call to pass 5 arguments `(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)` and added `applySharedColorViewport(rp, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)` inside the standalone `beginRenderPass` nested `try/finally` path.
   - Added `standaloneViewports` / `standaloneScissorRects` assertions in `pass.test.ts` for writable-depth standalone HiFi-TAA dynamic resolution fallback.
2. **`packages/render/src/ocean-dolphins/{placement,pass,pass.test}.ts` (`#2992`):**
   - Added `MutablePackOceanDolphinsResult` and pre-allocated `result` on `OceanDolphinsScratch` (plus optional `resultOut = scratch.result` on `packOceanDolphinsInto`), eliminating per-frame `{ visibleCount, cacheHit }` allocations.
   - Pre-allocated `#colorAttachment`, `#depthAttachment`, `#passDesc`, and `#packResult` on `OceanDolphinsPass`, wrapped the standalone fallback `beginRenderPass` in nested `try/finally` clearing `.view` handles (and in `destroy()`), and applied 5-arg `applySharedColorViewport` on standalone fallback.
   - Added standalone fallback viewport/scissor/descriptor-reuse assertions in `pass.test.ts`.
3. **`packages/worldgen/src/generators/{salt-flats-v1,cloud-forest-v1,salt-tepui.test}.ts` (`#3010`):**
   - Replaced naive `Math.floor(ctx.tilesAround0 / step)` tile wrapping in `salarGenerateTile` and `tepuiGenerateTile` with exact divisibility wrapping `ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts`.
   - Added `islandThree` (`tilesAround0 = 320`, `level: 7`, `ts: 2` vs `ts: 0`) regression tests in `salt-tepui.test.ts` for both `saltFlatsV1Generator` and `cloudForestV1Generator`.

## Checks & measurements

- `pnpm exec biome check --write` on the 9 edited files: clean (`0` fixes).
- `pnpm --filter @arcward/render exec tsc --noEmit` & `pnpm --filter @arcward/worldgen exec tsc --noEmit`: passed.
- `pnpm --filter @arcward/render exec vitest run --project node src/solar-corona/pass.test.ts src/ocean-dolphins/pass.test.ts`: `2/2` files, `9/9` passed (`[ocean-dolphins] CPU warm pack: ms=0.0138 normalised=0.0138 (factor=1.00)`, `[solar-corona] CPU packSolarCoronaUniformsInto: normalised=0.00675 ms/frame`).
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/generators/salt-tepui.test.ts`: `1/1` file, `4/4` passed (`salt-flats-v1 L0 tile: 8.94 ms`, `cloud-forest-v1 L0 tile: 8.64 ms`).
- `node tools/check/src/cli.ts`: `16/16` checks passed.
- `pnpm --filter @arcward/web run build`: built `1803` modules (`1.30s`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/solar-corona/pass.browser.test.ts src/ocean-dolphins/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: `3/3` files, `6/6` passed on Apple Metal 3 in `1.99s` (`[ocean-dolphins] gpu.ocean-dolphins 1080p high (f16=true, sw=false, drawn=128, calls=1): p50=0.0470 ms p95=0.3831 ms (n=16)`, `[solar-corona] 1080p high warm encode: normalised=0.065 ms, f16=true, totality=0.87, diamond=1.00, software=false, cap=2.5 ms`, `wgsl-compile.browser.test.ts` `1/1`).
