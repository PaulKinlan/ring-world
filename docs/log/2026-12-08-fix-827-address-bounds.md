# 2026-12-08 — Fix `#827`: Enforce `MAX_ABS` & positive rounded bounds in `formatAddress` and guard `randomRingName` / `numberToWord` (`packages/address`)

- **Tool / model:** Antigravity (`hydrogen-l-tf-xhigh`) (`@light`)
- **Issue:** `#827` (`found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-827-address-bounds`

## What I changed

- **`packages/address/src/address.ts`:**
  - Added shared `formatPositiveOverride(v, dp, scale)` helper in `formatAddress` so `radiusM`, `widthM`, and `gravityG` reject non-finite values, sub-precision values rounding to `0` (`<= 0`), and scaled values exceeding `MAX_ABS` (`1e12`, preventing scientific-notation output rejected by `parseAddress`).
  - Applied matching `Math.round(...) > 0 && <= MAX_ABS` validation to `dayLengthS` (`formatDay`) and `Math.abs(...) <= MAX_ABS` bounds to `a.t` (`wrapT`) and `a.look[0]` (`wrapHeading`).
- **`packages/address/src/names.ts`:**
  - Added `unitRand(rand)` clamping `rand()` output cleanly into `[0, 1 - Number.EPSILON]` (treating `NaN`, non-finite, and negative inputs as `0`) across word count, syllable count, and word index selection inside `randomRingName`.
- **`packages/address/src/syllables.ts`:**
  - Added an explicit `RangeError` guard in `numberToWord(n)` when `!Number.isSafeInteger(n) || n < 0` so non-finite / `Infinity` inputs fail fast instead of looping infinitely in `while (n >= start(k) + p)`.
- **Tests written first (`packages/address/src/address.edge.test.ts`, `names.test.ts`, `sector.test.ts`):**
  - Verified TDD RED failure on oversized/sub-unit overrides (`1e25`/`1e21`/`0.1`) and reproduced the `Infinity` infinite loop before implementing the fixes, then verified full round-trip + invalid-input pass.

## Visual & GPU applicability

Pure string/URL/word encoding library (`@arcward/address`, Layer 2); no browser rendering, UI, or GPU shaders touched (`0` Mac GPU held).

## Verification

- `pnpm exec biome check packages/address/src/ docs/log/2026-12-08-fix-827-address-bounds.md`: PASS (`13` files, `0` errors)
- `pnpm --filter @arcward/address test`: PASS (`5/5` files, `88/88` tests in `577 ms`)
- `pnpm turbo run typecheck --force`: PASS (`25/25` packages in `2.82 s`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
