# Fix #659: `worldgen/life` infinite recursion/loop guards and non-finite/non-integer validation

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm worker `terrain-fix`)
- **Date:** 2026-12-08
- **Issue:** #659
- **Branch:** `antigravity/fix-659-worldgen-life-guards`

## What I did

Audited `packages/worldgen/src/life/**` (excluding `life/placement/perf.browser.test.ts` from `#610`) and fixed four concrete safety bugs without changing any valid finite outputs or golden hashes:

1. **`packages/worldgen/src/life/shapes/grow.ts` (`growDecurrentTree`):** clamped `safeLevels = Number.isFinite(levels) ? Math.max(2, Math.round(levels)) : 2` and switched `isTerminal` to `level >= safeLevels - 1`, preventing unbounded recursion (`RangeError: Maximum call stack size exceeded`) when `levels <= 1` or non-finite.
2. **`packages/worldgen/src/life/shapes/foliage.ts` (`mergeLeafSitesForLod1`):** clamped `batchSize` to integer `>= 1` (`step`), preventing an infinite loop / OOM on `batchSize <= 0` or `NaN`.
3. **`packages/worldgen/src/life/placement/{density,place}.ts`:**
   - Guarded `!Number.isFinite(ts0) || !Number.isFinite(s) || !Number.isFinite(u)` returning `0` in `plantCover` and `speciesDensity`.
   - Validated `Number.isSafeInteger(key.ts) && Number.isSafeInteger(key.tu)` throwing `RangeError` in `placePlants`.
4. **`packages/worldgen/src/life/tree-of-life/assemblage.ts` (`provinceAssemblage`):** guarded non-finite `style.ridgeWeight` and `style.heightAmplitudeM` plus `total > 0` fallback so `AssemblageMember.abundance` stays strictly finite and sums to `1`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/worldgen run typecheck`: PASS
- `pnpm --filter @arcward/worldgen run lint`: PASS (`131` files, `0` issues)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/life/`: **6/6** files, **37/37** tests PASS (`8.56 s`, incl. placement, shapes, and `tree-of-life` goldens bit-identical)
