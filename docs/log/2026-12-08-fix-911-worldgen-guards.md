# Session Log — 2026-12-08 — `fix-911-worldgen-guards` (`#911`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-xhigh`, swarm worker `worldgen-terrain`)
- **Issue / PR:** `#911` (`bug`, `found`, `size-S`), `PR #912` (`Closes #911`)
- **Scope:** Strictly `packages/worldgen/src/{ecology,life,climate}/` + `docs/log/2026-12-08-fix-911-worldgen-guards.md` (disjoint from `#899` / `PR #909` `terrain/`).

## Root causes & fixes
1. **`packages/worldgen/src/life/tree-of-life/{biosphere,species}.ts`:**
   - Guarded non-finite `style.ridgeWeight`, `style.heightAmplitudeM`, `style.paletteOffsets`, and `biosphere` numeric inputs in `species.ts` (`styleTint`, `buildPlantSpecies`, `deriveSpecies`) so `deriveSpecies(..., badStyle)` and `generateTreeOfLife(spec, { provinceStyles: [badStyle] })` stay finite instead of emitting `NaN` fields.
   - Validated finite `spec.oceanFraction` (`RangeError`) and sanitized non-finite `star` / `light` fields in `biosphere.ts` (`lightProfile`, `starPigmentBaseline`, `generateBiosphere`).
2. **`packages/worldgen/src/life/shapes/{grow,foliage}.ts`:**
   - Added `heightM` validation (`RangeError` when non-finite, `<= 0`, or `min > max`) and `sanitizePlantShape` in `grow.ts` (clamping `levels` to `[2, 4]`, `branchesPerNode` to `[1, 6]`, and sanitizing `trunkTaper`, `lengthRatio`, `branchAngleDeg`, `gravitropism`, `leafSizeM`, `leafDensity`) so high `levels` cannot trigger exponential recursion and degenerate/non-finite traits cannot produce `NaN` buffers.
   - Updated `clampLeafPos` in `foliage.ts` so `maxY` takes precedence over `minY` when `minY > maxY` and `maxR <= 0` collapses horizontal radius to `(0, 0)` instead of inverting across the trunk axis.
3. **`packages/worldgen/src/ecology/{grid,food-web}.ts`:**
   - Prevented uint32 wrap in `fillColDynSuit` (`grid.ts`) when `mag * invTol >= 2^32` by saturating `shift` to `ECOLOGY_Q_MAX` (`mag >= 131_072 || mag * tol >= 131_072`).
   - Guarded non-finite `climateAffinity` fields in `buildFoodWeb` (`food-web.ts`) so caller-supplied `Species` never emit `NaN` `optimalTempC`, `tempToleranceC`, or `optimalWetnessQ16`.
4. **`packages/worldgen/src/climate/climate.ts`:**
   - Added missing `if (nu === 0) return;` guard in `marchAcross` so empty `heights` never index `out[-1]`.
   - Validated positive finite `cellM`, `rainoutM`, and `rechargeM` (`RangeError`) in `stepK` (`marchRow` / `marchAcross`).
   - Validated finite `sNorm`, `uNorm`, and optional `groundM` (`RangeError`) in `climateInto` / `climateAt`.

## Verification (2026-12-08, `task-6700`, zero failures)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm lint`: PASS (`1320` files checked, `0` errors, `1` pre-existing warning in `packages/noise/workbench/index.html`)
- `pnpm turbo run typecheck --affected`: PASS (`3/3`: `@arcward/worldgen`, `@arcward/sim`, `@arcward/web`)
- `pnpm --filter @arcward/worldgen exec vitest run --project node`: `31 passed | 1 skipped (32)` files, `194 passed | 1 skipped (195)` tests in `13.93 s` (`src/overview/picture.test.ts` skipped on Node by design).
- TDD red verified first (`4/4` target suites failed on the added `#911` regression cases before fixes, then `4/4` `45/45` passed, `generateTreeOfLife p50=0.1958 ms` with identical golden hashes `d62accc5`, `5e8d4848`, `2e8caf4d`).
