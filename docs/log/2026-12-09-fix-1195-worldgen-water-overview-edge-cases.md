# 2026-12-09 — Fix Worldgen Water & Overview Edge Cases (`#1195`)

**Agent:** `antigravity gemini-4-neon` (`m2-world`)  
**Issue:** `#1195`  
**Branch:** `antigravity/fix-worldgen-water-overview-edge-cases`

## What changed

Fixed 4 deterministic edge-case bugs found while auditing `packages/worldgen/src/{water,overview}/**`:

1. **`packages/worldgen/src/overview/inland-water.ts` (`accumulateCellOverlap`)**:
   - Switched `xb` boundary epsilon from metre space (`(sb - 1e-9) * invTexelS`) to texel space (`Math.max(xa, Math.floor(sb * invTexelS - 1e-9))`, matching `yb` on line 350) and guarded `if (sb <= sa) return false;`. On great/orbital rings (`sb ~ 1e8..9.6e11 m`), Float64 ULP exceeds `1e-9`, so `sb - 1e-9 === sb` previously spilled exact-boundary cells off the single-texel fast path.
2. **`packages/worldgen/src/water/fine/carve.ts` (`fineBlockCacheKey`, `fineCarveBlockAt`)**:
   - Added collision-free `fineBlockCacheKey(bi, bj)` preserving the fast numeric key (`bi * 131072 + (bj + 65536)`) within `|bj| < 65536` and safe-integer bounds, while falling back to `${bi}:${bj}` on wide open rings (`|bj| >= 65536`) or huge `bi` values so `(bi, 65536)` can never collide with `(bi + 1, -65536)`.
3. **`packages/worldgen/src/water/carve/valley.ts` (`carveInSet`)**:
   - Applied `interiorRimU(u, ctx.halfWidthM)` to the fine-grid gully block lookup (matching `fineCarveBlockAt` and `gatherFineCarves`), preventing exact `+halfWidthM` on block-aligned rings from resolving to out-of-range block `bj1 + 1`.
4. **`packages/worldgen/src/water/network/pack.ts` (`packNetwork`)**:
   - Added fail-closed `RangeError` guards for `nx`/`ny` in `[0, 0xffff]`, finite `originS`/`originU`/`cellM` (`cellM > 0` when `n > 0`), typed-array lengths `>= nx * ny`, and even lake polygon float counts, and copied `flags`/`down` via `.subarray(0, n)` so oversized backing arrays never overflow adjacent sections.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/worldgen typecheck`: **PASS**
- `pnpm --filter @arcward/worldgen lint`: **PASS** (`133` files, `0` issues)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/overview/ src/water/ src/terrain/golden.test.ts`: **11/11 passed (1 skipped), 77/77 tests PASS** (all terrain, overview, and water-network goldens bit-for-bit intact)
