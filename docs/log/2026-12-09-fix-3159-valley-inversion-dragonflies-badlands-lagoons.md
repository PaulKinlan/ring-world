# 2026-12-09 — Fix #3159 (valley-inversion, river-dragonflies, badlands-lagoons)

- **Tool / Model:** Antigravity (`worldgen-terrain`, `gemini-flash-next`)
- **Issue:** Closes #3159 (post-merge regressions from #3016, #3073, and #3086)
- **Branch:** `antigravity/fix-3159-valley-inversion-dragonflies-badlands-lagoons`

## Summary of Changes

1. **`packages/render/src/valley-inversion/` (#3016):**
   - `placement.ts`: Fixed `ring.gen` -> `ring.generator` in `valleyInversionSkipReason` so `'desert-dunes-v1'` / `'mesa-buttes-v1'` arid fast-skip activates on real `RingSpec` values; added pre-allocated `#syncResult` and `#packResult` slots on `ValleyInversionCellCache` (`writePackResult`, optional `opts` without `{}` default allocation) for zero per-frame allocations inside `encode()`.
   - `pass.ts`: Added 5-arg `applySharedColorViewport(pass, ctx.targets?.internalWidth, ctx.targets?.internalHeight, ctx.width, ctx.height)` on the standalone `beginRenderPass(this.#passDesc)` fallback inside nested `try/finally`.
   - `pass.test.ts` & `pass.browser.test.ts`: Replaced `gen:` with `generator:` across test specs, asserted pre-allocated result identity for `sync()` & `packValleyInversionInto()`, verified standalone `640x360` viewport/scissor, descriptor reuse, and nested `try/finally` view cleanup on exception.
2. **`packages/render/src/river-dragonflies/` (#3073):**
   - `placement.ts`: Added pre-allocated `scratch.result` on `RiverDragonfliesScratch` (`writePackResult`) and primitive ring cache field matching (`matchesRingCellCache` / `matchesRingGroundCache`), eliminating per-frame `PackRiverDragonfliesResult` and `[...].join('|')` heap allocations inside `encode()`.
   - `pass.ts`: Added pre-allocated `#colorAttachment`, `#depthAttachment`, and `#passDesc` on `RiverDragonfliesPass` and added 5-arg `applySharedColorViewport(...)` on the standalone fallback inside nested `try/finally`.
   - `pass.test.ts`: Added pre-allocated `scratch.result` identity assertions, standalone `640x360` viewport/scissor checks, descriptor reuse verification, and nested `try/finally` exception cleanup checks.
3. **`packages/worldgen/src/generators/` (#3086):**
   - `badlands-hoodoos-v1.ts` & `glacial-lagoons-v1.ts`: Gated coarse-LOD tile wrapping with `ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts` to avoid aliasing non-PoT coarse tiles onto `ts = 0`.
   - `badlands-lagoons.test.ts`: Added `islandThree` (`tilesAround0 = 320`, `level = 7, ts = 2`) non-PoT coarse-LOD parity & distinctness tests for both generators.
   - `salt-tepui.test.ts`: Removed stale `'18 total'` test title text.

## Verification & Measurements

- `pnpm exec biome check packages/render/src/valley-inversion/ packages/render/src/river-dragonflies/ packages/worldgen/src/generators/badlands-hoodoos-v1.ts packages/worldgen/src/generators/glacial-lagoons-v1.ts packages/worldgen/src/generators/badlands-lagoons.test.ts packages/worldgen/src/generators/salt-tepui.test.ts` — passed (`12` files, `0` issues)
- `pnpm --filter @arcward/render exec tsc --noEmit` — passed (`0` errors)
- `pnpm --filter @arcward/worldgen exec tsc --noEmit` — passed (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/valley-inversion/ src/river-dragonflies/` — passed (`2/2` files, `10/10` tests; `cpu.river-dragonflies warm pack: 0.0552 ms norm, factor=1.00`)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/generators/badlands-lagoons.test.ts src/generators/salt-tepui.test.ts` — passed (`2/2` files, `7/7` tests; `badlands-hoodoos-v1 L0 tile: 5.42 ms`, `glacial-lagoons-v1 L0 tile: 5.04 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/valley-inversion/pass.browser.test.ts src/river-dragonflies/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts` — passed (`3/3` files, `6/6` tests in `2.05s`; Metal 3 `river-dragonflies` `p50=0.1040 ms p95=0.1059 ms f16=true sw=false drawn=144`; `valley-inversion` `p50=0.2050 ms f16=true sw=false drawn=17`; `wgsl-compile` `1/1`)
- `node tools/check/src/cli.ts` — passed (`16/16` checks)
- `pnpm --filter @arcward/web run build` — passed (`1863` modules transformed, built in `1.67s`)
