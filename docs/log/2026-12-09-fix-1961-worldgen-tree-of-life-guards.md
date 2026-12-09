# Session Log — 2026-12-09 — Fix #1961 (`packages/worldgen/src/life/tree-of-life/` non-WASM guards)

**Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
**Issue:** #1961 (`Closes #1961`)
**Branch:** `antigravity/fix-1961-worldgen-tree-of-life-guards`

## What changed

Strictly inside `packages/worldgen/src/life/tree-of-life/{biosphere.ts,lineages.ts,species.ts,assemblage.ts,tree-of-life.test.ts}` (100% disjoint from PR #1909's `tree-of-life/wasm/`):

1. **`packages/worldgen/src/life/tree-of-life/biosphere.ts`:**
   - Added `default:` fallbacks to `conditionProfile()` and `lightProfile()`, nullish guards on `light`/`plates`/`orbit`/`artificial`/`star`/`colorRGB`, and `RangeError` guards for non-object `spec` or non-bigint `spec.seed` in `generateBiosphere()` (plus nullish `opts` normalization).
   - Guarded `rotateLinearHue()`, `jitterRgb()`, and `mixRgb()` against non-finite `angleRad`/`spread`/`t`/RGB channels and inverted `[minV, maxV]` bounds while preserving bit-exact output on all valid inputs.
2. **`packages/worldgen/src/life/tree-of-life/lineages.ts`:**
   - Validated `biosphere` object, `bigint` `seed`, and integer `lineageCount` in `[1, MAX_LINEAGES]` across `deriveLineage()` and `deriveAllLineages()` (eliminating the `NaN` `lineageCount` infinite recursion stack overflow in `deriveLineageScalar(biosphere, 0)` and invalid `new Array(...)` allocation).
   - Guarded `rootCountFor()`, `rootDescriptor()`, `baseFloraPlan()`, `mutateFloraPlan()`, and `deriveLineageScalar()` against non-finite `strangeness`/`aquaticFraction`/`heightScale`/`treeDepth`, empty `kingdoms`, and non-finite parent plan fields.
3. **`packages/worldgen/src/life/tree-of-life/species.ts`:**
   - Guarded `deriveTreeSpeciesBatch()` when `landFlora` is empty so non-empty `styles` no longer crashes dereferencing `primaryFlora.index`.
   - Guarded `sanitizeSlug()` on non-string inputs, `pickRole()` on negative `lineage.index`, `styleTint()` on missing `style.paletteOffsets`, `deriveSpecies()` on nullish `biosphere`/`lineage`, and `buildPlantSpecies()` / `deriveSpeciesScalar()` on non-finite `sizeRangeM` / `FloraBodyPlan` numeric fields.
4. **`packages/worldgen/src/life/tree-of-life/assemblage.ts`:**
   - Validated `tree`, `style`, and `bigint` `provinceSeed` in `provinceAssemblage()`, and normalized nullish `opts` / non-array `provinceStyles` in `generateTreeOfLife()`.
   - Guarded `sp.plant?.provinceStyles` array checks, sanitized non-finite `ruggedness`/`fit` (preserving strict weak ordering in `scored.sort(byFitDesc)`), clamped `dominanceSkew` into `[0, 1]`, and validated WASM/TS abundance weights so output abundances are always strictly finite and positive and sum to `1`.
5. **`packages/worldgen/src/life/tree-of-life/tree-of-life.test.ts`:**
   - Added deterministic regression test covering all malformed/non-finite/recursion/empty-flora/assemblage edge cases while verifying committed golden hashes remain bit-identical.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/worldgen typecheck`: **PASS**
- `pnpm --filter @arcward/worldgen exec biome check src/life/tree-of-life/`: **PASS** (`0` issues)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/life/tree-of-life/tree-of-life.test.ts src/life/tree-of-life/wasm/wasm.test.ts`: **PASS** (`2/2` files, `17/17` tests; golden hashes bit-identical `256bba90 / 5c2d06f6 / ff575ca4`, `generateTreeOfLife = 0.0519 ms` vs `2 ms`, WASM `4.81x` / `5.02x`).
