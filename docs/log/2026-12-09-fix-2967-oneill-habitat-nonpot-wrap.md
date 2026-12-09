# Session Log — 2026-12-09 — Fix non-PoT coarse-LOD `wrappedTs` in `oneill-habitat-v1` (#2967)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`worldgen-terrain`)
- **Branch:** `antigravity/fix-2967-oneill-habitat-nonpot-wrap` (from `origin/main` `dff31f7d`)
- **Issue:** Closes `#2967`

## Root Cause

`packages/worldgen/src/generators/oneill-habitat-v1.ts` wrapped `ts` by `Math.max(1, Math.floor(tilesAround0 / step))` unconditionally during coarse-LOD tile generation. On non-PoT cylinders such as `cylinderPresets.islandThree` (`tilesAround0 = 320`) at `level = 7` (`step = 128`), `Math.floor(320 / 128) = 2` falsely wrapped `ts = 2` (`baseSM = 16,384 m`) back onto `ts = 0` (`baseSM = 0`).

## Changes

- `packages/worldgen/src/generators/oneill-habitat-v1.ts`: guarded `wrappedTs` with `tilesAround0 % step === 0 ? floorMod(ts, tilesAround0 / step) : ts` (matching `oneill-banded-v1.ts` and `terraced-garden-v1.ts`), allowing non-PoT coarse-LOD `baseSM` to pass directly into exact circumference wrapping `floorMod(baseSM + (col - 1) * step, c)`.
- `packages/worldgen/src/generators/generators.test.ts`: added `islandThree` `L7 ts = 2` regression test verifying 0-ULP `Math.fround(heightAt(..., octavesForLevel(7)))` parity across `col = 1, 17, 33, 49` (including crossing `C = 20,480 m`) and verifying `tile2` does not alias `tile0`.

## Checks

- `pnpm exec biome check packages/worldgen/src/generators/oneill-habitat-v1.ts packages/worldgen/src/generators/generators.test.ts docs/log/2026-12-09-fix-2967-oneill-habitat-nonpot-wrap.md` (`Checked 2 files`, `No fixes applied`).
- `pnpm --filter @arcward/worldgen exec tsc --noEmit` (`0` errors).
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/generators/` (`10/10` files, `39/39` tests passed; `oneill-habitat-v1 L0 tile: 0.13 ms` `normalisedMs` vs `BUDGETS.tileGenMs * 10 = 40 ms`).
- `node tools/check/src/cli.ts` (`16/16` repo checks passed).
- `pnpm --filter @arcward/web run build` (`1,722` modules transformed, built in `1.57s`).

