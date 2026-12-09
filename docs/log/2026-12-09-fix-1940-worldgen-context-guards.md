# Session Log — 2026-12-09 — Fix #1940: `@arcward/worldgen` `RingContext` & Province Guards

- **Agent / Model:** `m2-craft` (`antigravity gemini-4-neon`)
- **Issue:** `#1940`
- **Branch:** `antigravity/fix-1940-worldgen-context-guards`
- **Scope:** Strictly `packages/worldgen/src/context/{ring-context.ts,ring-context.test.ts}` + this session log.

## Summary of Changes
1. **`packages/worldgen/src/context/ring-context.ts`**:
   - **`ringContext(spec)`**: Added explicit `RangeError` guards for nullish/non-object `spec`, non-`bigint` `spec.seed`, empty/non-string `spec.gen`, safe-integer overflow on `circumferenceM / CIRC_QUANTUM_M` & `tilesAround0 = circumferenceM / TILE_BASE_M`, and subnormal `widthM` whose `invHalfWidthM = 1 / halfWidthM` overflows to `Infinity`.
   - **`provincePeriodSOf(spec)`**: Guarded nullish/non-finite/non-positive `circumferenceM` & `widthM` (`-> 8`) and infinite ratio overflow (`-> 8192`) so it never returns `NaN`.
   - **`evalBuilderRowTerms()` & `evalBuilderRaw()`**: Guarded non-finite parameters and extreme finite coordinates (`|uNorm| > 1e150`, `|sNorm| > 1e15`) where `uNorm * uNorm` or `sNorm * builderPeriodS` previously overflowed to `Infinity` and propagated `NaN` from `dcos(Infinity)` / `fbm2(..., Infinity)`, preserving bit-exact results for all normal coordinates.
   - **`sampleProvinceInto()`**: Added `resetProvinceBlend()` fallback clearing stale scratch fields on degenerate `ctx` (`provincePeriodS < 1`, empty `provinceStyles`/`provinceCdf`) or `sumW <= 0`; clamped `periodS` to signed 32-bit max (`0x7fffffff`), clamped `yP` to `[-1e9, 1e9]` to prevent `Int32Array` truncation & Voronoi collapse on extreme `|uNorm|`, guarded non-finite `sNorm`/`uNorm`, and bounded `stIdx` to `styles.length - 1` for mismatched `provinceCdf` lengths.
   - **`provinceBlendAt()`**: Guarded degenerate `ctx` (`tilesAround0 <= 0`, non-finite inverses), non-finite `ts0`/`s`/`u`, and pre-wrapped `nTs0` & `carry` modulo `tilesAround0` ahead of `nTs0 += carry` so extreme `ts0 = 1e308, s = 1e308` never overflows to `Infinity` -> `NaN`.
2. **`packages/worldgen/src/context/ring-context.test.ts`**:
   - Added regression tests covering all `ringContext()`, `provincePeriodSOf()`, `evalBuilderRowTerms()`, `evalBuilderRaw()`, `sampleProvinceInto()`, and `provinceBlendAt()` edge cases.

## Verification & Measurements
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/worldgen run typecheck`: PASS (`tsc --noEmit`)
- `biome check packages/worldgen/src/context`: PASS (`2` files, `0` errors, `0` warnings)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/context/ring-context.test.ts src/terrain/golden.test.ts`: **2/2 files, 6/6 tests PASS** (`ring-context.test.ts` 5/5 in `60 ms`; `terrain/golden.test.ts` 20 tiles/preset bit-exact in `3.75 s`).
