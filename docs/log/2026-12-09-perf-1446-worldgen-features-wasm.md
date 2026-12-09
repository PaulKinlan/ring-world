# Session Log: `perf-worldgen-features-wasm` (`#1446`)

- **Tool / Model:** Antigravity (`render-taa`, `gemini-flash-next`)
- **Date:** 2026-12-09
- **Issue:** [#1446](https://github.com/PaulKinlan/ring-world/issues/1446)
- **PR:** [#1451](https://github.com/PaulKinlan/ring-world/pull/1451)

## Summary & Scope

Implemented two synchronous `<= 4,096 B` hand-written WAT/WASM kernels inside `packages/worldgen/src/features/wasm/` to accelerate `@arcward/worldgen` notable-features terrain evaluation while preserving 100% pure-TypeScript fallback (`workerd`-safe), exact bit-for-bit parity across all 5 ring presets and Great Ring `s = 0` seams (`tilesAround0 > 2^31`), and zero external scope edits (`0` edits to `packages/core`, `pnpm-lock.yaml`, `package.json`, `packages/worldgen/src/index.ts`, or `golden/**`):

1. **`features-grid-kernel.wat` / `.wasm` (`3,543 B <= 4,096 B`, imports `env.dsin` only):**
   - `fillSectorBaseHeights(nx, ny, ...)`: separable `(nx <= 128, ny <= 48)` sector coarse lattice evaluation matching `evalBaseHeightNormalised` bit-for-bit (`0` ULP), hoisting column wrap/floor/fade/hash work, row terms/rim weights, contiguous cell gradients, and 9-cell Voronoi province blends in linear memory.
2. **`features-probe-kernel.wat` / `.wasm` (`4,086 B <= 4,096 B`, imports `env.dsin` & `env.dcos`):**
   - `evalBaseAt(absS, u, octaveEnd)`: bit-exact `baseHeightAtAbs` scalar evaluator using `f64` `ts0` & `tilesAround0` representation so Great Ring seams (`tilesAround0 = 15,020,740,608 > INT32_MAX`) never overflow 32-bit signed integers.
   - `evalVistaEye17(absS, u, h0, detailed)`: fuses all 4x2 (`detailed=0`) or 8x4 (`detailed=1`) horizon & arch-clearance ray probes in a single linear-memory call.
   - `evalStencil8(ps, pu, spanM, octaveEnd)`: fills all 8 stencil neighbors `(hE..hSW)` in one WASM call with warm Voronoi cache reuse.
   - `snapFindBaseCandidate(startK, sSafe, uSafe, sLo, sHi, uLo, uHi, radiusM)`: scans `[startK..24]` center + concentric 8-direction offsets using exact `TERRAIN_OCTAVES = 12` `isBaseWalkableAbs` slope/water checks (`dh^2 <= 0.88 * 0.88`) and exits on the first walkable coordinate before TS confirms carved water with `probeStandableAbs`.
3. **Call-site wiring (`sector.ts`, `probe.ts`, `walking.ts`, `wasm.test.ts`):**
   - Exposed retained `*Ts` helpers (`baseHeightAtAbsTs`, `evalVistaEye17Ts`, `snapToStandableNearTs`) for fallback and parity testing.
   - Removed per-cell coastal `[hE..]`/`xs[...]`/`ys[...]` JS array allocations in `sector.ts`.
   - Shared `evalStencilHeightsInto` across `sector.ts` refinement and `walking.ts` (`getWalkCellFeature`).
   - Added `wasm.test.ts` enforcing `< 4,096 B` binary caps, `0`-ULP parity on all 5 presets (`small`, `tuned`, `orbital`, `bishop`, `great`), Great Ring `s = 0` negative seams, and `@arcward/perfkit` `measureBudget` Rule-9 `<= 10x` checks (`0` raw `performance.now()` in `*.test.ts`).

## Baseline vs Final Measurements

| Metric | Baseline (Pure TS) | Final (WAT/WASM) | Speedup / Check |
| --- | --- | --- | --- |
| Grid kernel binary (`features-grid-kernel.wasm`) | — | **`3,543 B`** | `<= 4,096 B` |
| Probe kernel binary (`features-probe-kernel.wasm`) | — | **`4,086 B`** | `<= 4,096 B` |
| Coarse sector grid (`38x39`, Great Ring, `measureBudget`) | `1.851 ms` | **`0.119 ms`** (`0.119 ms` norm) | **`15.57x`** |
| Detailed 8x4 vista batch (`24x` calls, `measureBudget`) | `1.436 ms` | **`0.112 ms`** | **`12.84x`** |
| Radial standable snap (`64x` calls, `measureBudget`) | `5.256 ms` | **`0.328 ms`** | **`16.05x`** |
| `sectorFeatures` (`small sec(6,0)`, warm water) | `5.99 ms` | **`1.18 ms`** (Chromium: `1.36 ms`) | **`5.08x`** (`< 30 ms`) |
| `sectorFeatures` (`great sec(41454,-58)`, warm water) | `12.93 ms` | **`8.94 ms`** (Chromium `sec(0,-68)`: `4.66 ms`) | **`1.45x`** (`< 30 ms`) |
| `featuresNear` `s = 0` seam wrap test (`features.test.ts`) | `4,954 ms` | **`2,123 ms`** (isolated `src/features/`) | **`2.33x`** |

## Verification

- `node packages/worldgen/src/features/wasm/build.ts --check`: PASS (`features-grid-kernel.wasm=3543B, features-probe-kernel.wasm=4086B; limit 4096B each`).
- `pnpm exec biome check packages/worldgen/src/features docs/log/2026-12-09-perf-1446-worldgen-features-wasm.md`: `11` files, `0` warnings/errors.
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`).
- `pnpm exec turbo run typecheck lint --affected --concurrency=4`: `6/6` PASS (`@arcward/worldgen`, `@arcward/sim`, `@arcward/web`).
- `pnpm --filter @arcward/worldgen exec vitest run src/features/`: `3/3` test files, `20/20` tests PASS (`wasm.test.ts` `4/4` Node, `features.test.ts` `14/14` Node, `worker.browser.test.ts` `2/2` Chromium Web Worker: `featuresNear small=0.590 us`, `great=0.880 us`).
- `pnpm --filter @arcward/worldgen exec vitest run --project node`: `48 passed | 1 skipped (49)` (`269 passed | 1 skipped (270)` in `13.45s`; `1` pre-existing skip in `src/overview/picture.test.ts`; full-suite `wasm.test.ts`: `grid=16.46x`, `vista24=14.76x`, `snap64=16.65x`).
- `pnpm --filter @arcward/web build`: `616` modules transformed, built in `560ms`, PASS.
