# Session Log: `perf-worldgen-features-wasm` (`#1446`)

- **Tool / Model:** Antigravity (`render-taa`, `gemini-flash-next`)
- **Date:** 2026-12-09
- **Issue:** [#1446](https://github.com/PaulKinlan/ring-world/issues/1446)

## Goal

Accelerate `packages/worldgen/src/features/` (`sectorFeatures`, `evalVistaEye17`, `snapToStandableNear`, `probeStandableAbs` base-height/stencil queries, shoreline bisection, and `featuresNear`) with synchronous `<= 4,096 B` WAT/WASM kernels while preserving 100% pure-TS fallback (`workerd`-safe), exact parity across all 5 presets and `s = 0` wrapping, and Rule-9 `<= 10x` CI budget checks via `@arcward/perfkit` `measureBudget`.

## Baseline Measurements (before edits, `origin/main@cb9e51d6`)

- `pnpm --filter @arcward/worldgen exec vitest run src/features/features.test.ts`: `11.16s` (`14/14` pass; `wraps featuresNear cleanly across the s = 0 ring seam`: `4,954 ms`; `sectorFeatures (small sec(6,0)) warmWater=5.99 ms`; `sectorFeatures (great sec(41454,-58)) warmWater=12.93 ms`; `featuresNear warm=1.977 us`).
- Component profiling (Vite SSR Node):
  - Coarse grid (`38 x 39 = 1,482` samples, `coarseOctaves = 3`): TS `2.30–2.36 ms`.
  - `200x snapToStandableNear` (`small`/`great`): `30.81 ms` / `10.57 ms`.
  - `200x evalVistaEye17(..., false)`: `3.34 ms` / `2.82 ms`.
  - `200x 8-pt walk stencil`: `3.04 ms` / `5.07 ms`.
  - `featuresNear` wide seam equivalent (`smallS * 0.5 + 512` radius, `1,573` features): `2,579.2 ms`.

## Plan

1. Add `packages/worldgen/src/features/wasm/features-grid-kernel.wat` (`<= 4,096 B`) for separable `nx <= 128`, `ny <= 48` sector coarse lattice `evalBaseHeightNormalised`.
2. Add `packages/worldgen/src/features/wasm/features-probe-kernel.wat` (`<= 4,096 B`) for fused `evalVistaEye17`, `evalStencil8`, `snapFindBaseCandidate` (early-exit `isBaseWalkableAbs` over `0..24`), and `bisectShoreBase`.
3. Wire into `sector.ts`, `probe.ts`, and `walking.ts` keeping exact pure-TS fallback and bit-exact parity (`0 ULP` / `SectorFeatures` & `featuresNear` equality).
4. Verify `build.ts --check`, `features.test.ts`, `wasm.test.ts`, full `@arcward/worldgen` suite, `biome`, `tools/check`, `turbo typecheck lint --affected`, and `@arcward/web` build.
