# 2026-12-09 — Fix `worldgen/overview/inland-water.ts` column wrap & TS/WASM parity (`#2221` follow-up)

- **Tool & model:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/fix-worldgen-inland-water-parity`
- **Ref:** `Refs #1644`
- **Conflict guard:** Touches only `packages/worldgen/src/overview/inland-water.{ts,test.ts}` and this log (`0` edits to `index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`).

## Root causes fixed

1. **`startColumnForSM` re-association (`packages/worldgen/src/overview/inland-water.ts`)**
   - Restored `Math.floor(floorMod(sM / circumferenceM, 1) * periodS)` (replacing `floorMod(sM, circumferenceM) / circumferenceM`) while keeping the non-finite / negative / `>= periodS` bounds clamps so `(C = 3.7e7, P = 1234)` unwrapped coordinates map identically to pre-`#2221` indexing.
2. **TS fallback vs `inland-water-kernel.wat` `±Infinity` parity (`applyInlandWater`)**
   - Replaced `!Number.isFinite(cover) || cover < need` with `!(cover >= need)` to match WASM `f64.ge` (`+Infinity` stamps as water while `NaN` still skips).
   - Replaced `Number.isFinite(level) && level < band.heights[h]` with `level < band.heights[h]` to match WASM `f32.lt` (`-Infinity` lowers height while `NaN` still skips).

## Verification

- Added regression tests in `packages/worldgen/src/overview/inland-water.test.ts` covering `C = 3.7e7, P = 1234` unwrapped `sM` coordinates and TS-fallback vs WASM parity for `coverM2 = +Infinity / NaN` and `levelM = -Infinity / NaN`.
- Checked post-final-edit: `biome check`, `@arcward/worldgen` `tsc --noEmit`, `node tools/check/src/cli.ts`, `@arcward/worldgen` Node Vitest, and `turbo run typecheck lint --affected`.
