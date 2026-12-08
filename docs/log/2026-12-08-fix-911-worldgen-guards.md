# Session Log — 2026-12-08 — `fix-911-worldgen-guards` (`#911`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-xhigh`, swarm worker `worldgen-terrain`)
- **Issue:** `#911` (`bug`, `found`, `size-S`)
- **Scope:** Strictly `packages/worldgen/src/{ecology,life,climate}/` + `docs/log/2026-12-08-fix-911-worldgen-guards.md` (disjoint from `#899` `terrain/`).

## What was found
1. `packages/worldgen/src/life/tree-of-life/{species,biosphere}.ts`: `deriveSpecies` and `styleTint` lack `Number.isFinite` guards on `style.ridgeWeight`, `style.heightAmplitudeM`, and `style.paletteOffsets` (unlike `provinceAssemblage` fixed in `#659`); `generateBiosphere` also misses non-finite guards on `spec.oceanFraction`, `spec.star`, and `spec.light`.
2. `packages/worldgen/src/life/shapes/{grow,foliage}.ts`: `growDecurrentTree` lacks an upper clamp on `levels` (so high custom `levels` recurse exponentially); `growTree` lacks validation/sanitizing for non-finite/non-positive `heightM` and extreme/non-finite `shape` traits; `clampLeafPos` prioritizes `minY` over `maxY` when `minY > maxY` and can invert `(x, z)` when `maxR < 0`.
3. `packages/worldgen/src/ecology/{grid,food-web}.ts`: `fillColDynSuit` uses `(Math.imul(mag, invTol[sp]) >>> 0) >>> 1`, which wraps modulo `2^32` for large finite `seasonTempDelta`; `buildFoodWeb` propagates non-finite `climateAffinity` into `optimalTempC`, `tempToleranceC`, and `optimalWetnessQ16`.
4. `packages/worldgen/src/climate/climate.ts`: `marchAcross` omits an empty `heights` guard (`out[-1] = 0`); `marchRow` and `marchAcross` do not reject non-positive or non-finite `cellM`, `rainoutM`, `rechargeM`; `climateInto` propagates non-finite `sNorm`, `uNorm`, or `groundM`.

## What changed
- Claimed `#911`, branched from `origin/main`, opened Draft PR (in progress).
