# 2026-12-08: fix #945 (`@arcward/light` `u/R` overflow and float32 uniform bounds)

- **Agent:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Issue:** `#945` (filed while auditing `@arcward/light` after `#930`)
- **Files:**
  - `packages/light/src/sanitize.ts` (`safeRatio`, `safeF32Ratio`, `writeLocalSunDir`)
  - `packages/light/src/squares.ts` (`squaresDayLengthS`, `squaresDuskDurationS`, `squaresLightInto`, `squaresPackUniforms`)
  - `packages/light/src/artificial/artificial.ts` (`artificialLightInto`)
  - `packages/light/src/light.test.ts`, `packages/light/src/artificial/artificial.test.ts`

## Fixes

1. **Overflow-safe `sunDirLocal` normalization (`sanitize.ts`, `squares.ts`, `artificial/artificial.ts`):** Extracted allocation-free `writeLocalSunDir(vx, u, radiusM, vz, out)`, preserving the fast `dsqrt` path for normal coordinates (`|u / radiusM| <= 1e100`), switching to `@arcward/detmath` `dhypot` for extreme finite ratios (`|u / radiusM| > 1e100`), and returning unit `[0, +-1, 0]` when `u / radiusM` itself overflows float64 (`±Infinity`). Prevents `[0, -0, 0]` / `NaN` collapse when `u` is huge and `radiusM` is small positive.
2. **Finite squares day/dusk/float32-uniform guards (`sanitize.ts`, `squares.ts`):** Added `safeRatio` for `squaresDayLengthS` (`periodS / count`) and `squaresDuskDurationS` (`2 * phiEdge / omegaP`), and `safeF32Ratio` (`Number.isFinite(Math.fround(ratio))`) in `safeHalfWidthOverR` and `squaresPackUniforms` `out[5]` so float32 GPU uniform packing never leaks `Infinity` under degenerate small positive radii.

## Verification

- `pnpm --filter @arcward/light test`: **`5/5` files, `35/35` tests PASS** in `348 ms` (`lightAtInto + lightUniforms: 0.720 us/call`, `artificialLightInto + artificialPackUniforms: 0.946 us/call`).
- `pnpm --filter @arcward/light typecheck`: **PASS**.
- `pnpm -s biome check packages/light/` (`23` files, `0` errors) and `node tools/check/src/cli.ts`: **PASS**.
