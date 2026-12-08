# Fix #645: Worldgen water binary pack bounds and non-finite query guards

- **Date:** 2026-12-08
- **Tool / Model:** Antigravity (`gemini-4-neon`), swarm worker `waterfalls`
- **Issue:** #645 (`bug(worldgen/water): unpackNetwork lacks lake polygon/pad4 bounds checks and waterAt/gatherRegion fail on non-finite coords`)
- **Branch:** `antigravity/fix-645-worldgen-water-bounds`

## What changed

Strictly inside `packages/worldgen/src/water/**`:

1. **`packages/worldgen/src/water/network/pack.ts`**
   - Replaced 32-bit bitwise `pad4 = (x) => (x + 3) & ~3` with exact non-bitwise `x + ((4 - (x % 4)) % 4)` so `packedNetworkLayout(n)` never overflows to negative offsets when `n` or `2 * n` exceeds `2^31 - 1` (max `uint16 * uint16` grid is `65535^2`). Added safe non-negative integer validation on `n`.
   - In `unpackNetwork(buf)`, rejected odd header `polyFloats` and validated each lake's `(start, count)` polygon slice (`count % 2 === 0`, `start <= polyFloats`, `count <= polyFloats - start`) with `RangeError` **before** allocating `new Float32Array(count)`.
2. **`packages/worldgen/src/water/water-at.ts`**
   - Added a finite-coordinate guard in `waterAt(ts0, s, u)` so `NaN` / `±Infinity` returns a dry `WaterSample` immediately.
3. **`packages/worldgen/src/water/carve/valley.ts`**
   - Guarded `gatherRegion` against non-finite inputs, `halfS < 0`, `u1 < u0`, overflowing `halfU` / `rUnits`, and non-safe-integer search bounds `(k, ix ± k, iy ± k)`, clearing `set.provinces` and leaving `set.fineGrid = null` (including when `gatherFineCarves` returns an empty grid) instead of hanging in the site-search loop or indexing `siteXs[-1]`.
   - Guarded `carveInSet` against `set.ctx === null` and non-finite `(sAbs, u, base)`, resetting `info` to dry if provided and returning `base`.
   - Guarded `carvePoint` against non-finite `(ts0, s, sAbs, u, base)` before `pointSetFor` so `pointSet` cache state is never poisoned and stale `WaterInfo` is reset to dry.
4. **`packages/worldgen/src/water/fine/carve.ts`**
   - Guarded `gatherFineCarves` against non-finite inputs, `halfS < 0`, `u1 < u0`, overflowing `(sMin, sMax)`, and non-safe-integer block indices `(bi0, bi1, bj0, bj1)` before resizing `gridOut.blocks` or looping (preventing an IEEE-754 `bi++ === bi` infinite loop + `RangeError: Invalid array length` on huge finite extents like `1e308`).
5. **Regression tests**
   - `packages/worldgen/src/water/network/network.test.ts`: verified `packedNetworkLayout` for `n = 0x4000_0001` and `n = 65535 * 65535`, invalid cell counts, and `unpackNetwork` rejection of odd `polyFloats`, `count = 0xffff_ffff`, out-of-bounds slices, `start` overflow, and odd lake polygon `count`.
   - `packages/worldgen/src/water/carve/carve.test.ts`: verified `waterAt`, `gatherRegion` (both coarse `small` and fine-lattice `orbital` rings), `gatherFineCarves`, `carveInSet`, and `carvePoint` on `NaN`, `±Infinity`, negative `halfS`, inverted `u0 > u1`, and `1e308` overflow extents without hanging, throwing, or poisoning `pointSet`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/worldgen typecheck`: PASS
- `pnpm --filter @arcward/worldgen lint`: PASS (`127` files, `0` issues)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/water/`: **6/6** files, **46/46** tests PASS (`4.29 s`, incl. `golden.test.ts` bit-for-bit unchanged)
