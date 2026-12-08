# 2026-12-08: Fix core floorMod wrap, normalisePos ts0 bounds, renderTargetExtent, and parseFlags (#683)

**Tool / model:** Antigravity (Gemini 4 Neon)  
**Issue:** #683  
**Branch:** `antigravity/fix-683-core-coords-flags`

## What was fixed

1. **`packages/core/src/coords.ts`:**
   - `floorMod(a, n)`: normalizes `-0` to `+0` and clamps tiny negative values whose `r + n` rounds up to `n` (e.g. `floorMod(-1e-5, greatC) === greatC`, which previously made `fromAbsS(-1e-5, greatC)` return `ts0 === tilesAround`) to `0`.
   - `normalisePos(pos, circumferenceM)`: checks `Number.isInteger(pos.ts0) && pos.ts0 >= 0 && pos.ts0 < tiles` on the fast path so out-of-range or fractional `ts0` is normalised even when `0 <= pos.s < TILE_BASE_M`.
   - `deltaS(a, b, circumferenceM)`: normalizes `-0` to `+0`.
   - `tileEdgeM(level)` & `tilesAround(level, circumferenceM)`: reject invalid tile levels (`!Number.isInteger(level) || level < 0 || level >= TILE_LEVELS`) and non-positive/non-finite circumferences with `RangeError`.
2. **`packages/core/src/render-targets.ts`:**
   - `renderTargetExtent(basisPx, scale)`: returns `1` on non-finite inputs or overflow instead of `NaN`/`Infinity`.
3. **`packages/core/src/flags.ts`:**
   - `parseFlags(search)`: reads all repeated `?flags=` query params (`getAll('flags')`) instead of only the first.
4. **Tests:** Extended `coords.test.ts` and `render-targets.test.ts`, and added `flags.test.ts`.

## Checks

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/core run typecheck && lint && test`: PASS
