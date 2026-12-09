# 2026-12-09 fix-worldgen-terrain-guards

Tool: Antigravity (`worldgen-terrain`, Hydrogen L TF High). Branch: `antigravity/fix-worldgen-terrain-guards`.
Refs #1644.

## What changed

Scoped strictly to `packages/worldgen/src/terrain/{raycast,ground,layers,tile,job}.ts`,
`packages/worldgen/src/terrain/wasm/{runtime,scalar-runtime}.ts`, and new
`packages/worldgen/src/terrain/guards.test.ts`. No changes to `public.ts`, `index.ts`,
`golden-cases.ts`, `packages/core`, or `.github/workflows/**`.

Every added guard leaves finite, valid inputs bit-for-bit identical (verified by `golden.test.ts`,
`golden.browser.test.ts`, `seam.browser.test.ts`, `wasm.test.ts`, and `wasm-scalar.test.ts`;
zero banned `Math.*`, `Date`, `**`, or float reorders).

- **`raycast.ts`**: guard nullish/non-object `ctx` or `ctx.spec` before reading
  `ctx.spec.circumferenceM`, validate `ctx.invTilesAround0 > 0` and `ctx.invHalfWidthM > 0`, use
  safe water id fallback `ctx?.materialIds?.water ?? 0`, and check `dir.length >= 3`.
- **`ground.ts`**: `groundFor` safely returns a flat 0-dimension `Ground` on nullish/missing
  `ctx`/`ctx.spec`; `groundFromHeight` validates callable height samplers; `sweepCapsule` checks
  `isFinitePos` after penetration lifting/nudging so extreme near-overflow depths never return
  non-finite `h`.
- **`layers.ts`**: `assertValidContext` enforces `invTilesAround0 > 0` and `invHalfWidthM > 0`;
  `evalBaseHeightNormalisedTs` calls `assertValidContext(ctx)` consistently with `heightAt` /
  `baseHeightAt`; `classifyMaterialAtSnowLine` returns water on non-finite `heightM` and rock on
  non-finite `slope` instead of falling through comparisons to grass.
- **`tile.ts` & `job.ts`**: `generateTileImpl` validates `invTilesAround0 > 0`, `invHalfWidthM > 0`,
  non-empty `provinceStyles`, and `materialsById`; `jobHandler.handle` safely passes `job?.key`
  so nullish jobs throw clean `RangeError`s.
- **`wasm/runtime.ts` & `wasm/scalar-runtime.ts`**:
  - `seedTerrainKernelWasmModule` / `seedTerrainScalarWasmModule` check
    `typeof WebAssembly === 'object' && typeof WebAssembly.Module === 'function'` before
    `instanceof WebAssembly.Module` (prevents `ReferenceError` where `WebAssembly` is absent).
  - `ensureRingTables` validates `ctx`, `provinceStyles`, `provinceCdf`, `builderOctaves`,
    `localOctaves`, and finite CDF / style numbers before updating `rt.lastCtx`.
  - `fillTileBaseHeightsWasm` and `classifyTileMaterialsWasm` require exact `Float64Array` /
    `Float32Array` / `Uint8Array` instances, reject negative tile coordinates in `fillTileBaseHeightsWasm`,
    and validate `ctx.materialIds`.

## Tests & Checks (after final edit)

- `packages/worldgen/src/terrain/guards.test.ts`: 4/4 pass (all 4 fail against `origin/main`).
- `biome check packages/worldgen/src/terrain/`: 25 files, 0 errors/fixes.
- `pnpm --filter @arcward/worldgen exec tsc --noEmit`: pass.
- `pnpm --filter @arcward/worldgen test` (Node + Chromium): 88 passed, 1 skipped (89 files);
  409 passed, 1 skipped (410 tests) — includes `golden.browser.test.ts` and `seam.browser.test.ts`.
  (`vitest run --project node`: 66 passed, 1 skipped of 67 files; 376 passed, 1 skipped of 377 tests;
  all `src/terrain/` tests passed.)
- `node tools/check/src/cli.ts`: pass.
- `pnpm exec turbo run typecheck lint --affected`: 42/42 pass.
