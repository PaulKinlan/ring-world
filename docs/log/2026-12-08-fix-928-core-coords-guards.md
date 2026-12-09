# 2026-12-08: Guard `packages/core/src/coords.ts` modulus/circumferenceM, tile level bounds, and non-finite coordinates (#928)

**Tool / model:** `[antigravity hydrogen-l-tf-xhigh]`  
**Issue:** `#928`  
**Branch:** `antigravity/fix-928-core-coords-guards`

## What Was Fixed
1. **`packages/core/src/coords.ts`:**
   - Added `assertPositiveFinite(name, value)` and applied it consistently across `floorMod` (`n`), `tilesAround` (`circumferenceM`), `wrapAbsS`, `fromAbsS`, `normalisePos`, `deltaS`, and `deltaPosS` so non-finite or non-positive modulus/circumference throws `RangeError` (matching `tilesAround` from `#683` rather than dividing/modulo-ing into `NaN`).
   - Added non-finite coordinate sanitization (`NaN`/`±Infinity` collapsing cleanly to `0`, avoiding `-0`) in `floorMod`, `fromAbsS`, `normalisePos` (both fast-path check and slow-path fallback), `deltaS`, `deltaPosS`, and `tileKeyAt`.
   - Validated `k.level` bounds in `parentKey` (`[0, TILE_LEVELS - 2]`) and `childKeys` (`[1, TILE_LEVELS - 1]`) and normalized `-0` tile coordinates (`+ 0`).
2. **`packages/core/src/coords.test.ts`:**
   - Added unit assertions verifying `RangeError` on non-positive/non-finite modulus & circumference and out-of-range `parentKey`/`childKeys` levels, plus finite sanitization on non-finite coordinates.

## Verification
- `pnpm --filter @arcward/core test`: `12/12` files, `100/100` tests (`731 ms`).
- `pnpm biome check packages/core/src/coords.ts packages/core/src/coords.test.ts`: passed.
- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm turbo run typecheck lint --force`: `50/50` tasks successful (`4.979 s`).
- Cross-workspace Node/unit test sweep (`0` failures across 22 packages):
  - `@arcward/address`: `5/5` (`89/89`, `681 ms`)
  - `@arcward/content`: `4/4` (`45/45`, `418 ms`)
  - `@arcward/light`: `5/5` (`35/35`, `524 ms`)
  - `@arcward/sim --project node`: `21 passed | 1 skipped (22)` (`184 passed | 1 skipped`, `3.77 s`)
  - `@arcward/worldgen --project node`: `31 passed | 1 skipped (32)` (`197 passed | 1 skipped`, `16.67 s`)
  - `@arcward/ui --project node`: `16/16` (`75/75`, `317 ms`)
  - `@arcward/render --project node`: `89/89` (`541/541`, `4.16 s`)
  - `@arcward/web --project node`: `38/38` (`228/228`, `7.33 s`)
  - `@arcward/audio --project node`: `11/11` (`54/54`, `1.80 s`)
  - `@arcward/input --project node`: `3/3` (`20/20`, `269 ms`)
  - `@arcward/obs --project node`: `9/9` (`71/71`, `284 ms`)
  - `@arcward/ringspec --project node`: `3/3` (`29/29`, `774 ms`)
  - `@arcward/rng --project node`: `4/4` (`27/27`, `384 ms`)
  - `@arcward/transport --project node`: `4/4` (`12/12`, `458 ms`)
  - `@arcward/detmath --project node`: `6/6` (`68/68`, `347 ms`)
  - `@arcward/noise --project node`: `3/3` (`39/39`, `1.06 s`)
  - `@arcward/testkit --project node`: `3/3` (`24/24`, `530 ms`)
  - `@arcward/tool-check`: `2/2` (`19/19`, `311 ms`)
  - `@arcward/tool-logs`: `7/7` (`57/57`, `210 ms`)
  - `@arcward/tool-trace`: `4/4` (`26/26`, `6.34 s`)
  - `@arcward/collector`: `13/13` (`141/141`, `3.02 s`)
