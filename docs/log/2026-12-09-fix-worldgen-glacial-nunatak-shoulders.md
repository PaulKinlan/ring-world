# 2026-12-09 — Widen `glacial-icecap-v1` Foreground Nunatak Massif Shoulders

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Related issue:** `Refs #2219` (visual polish from live Apple Metal 3 check `#3832`)
- **Branch:** `antigravity/fix-worldgen-glacial-nunatak-shoulders`

## What changed

- **`packages/worldgen/src/generators/glacial-icecap-v1.ts`:**
  - Replaced the narrow high-frequency `ridged2(ctx.ridgedSeed, lx, ly, localOct)` nunatak mask (`smoothstep(0.64, 0.78)`) with a dedicated integer-periodic broad massif wavelength (`nunatakMassifPeriodS`: `~2,200 m` on open rings, `~1,200 m` on closed O'Neill cylinders, `1`-octave `ridged2`) and widened smooth shoulder curve (`smoothstep(0.48, 0.92)` with quadratic shoulder ease `m * (0.65 + 0.35 * m)`).
  - Keeps foreground granite nunataks spanning dozens of vertices across coarse CDLOD tiles with sculpted alpine shoulders instead of sub-cell triangle needles, while cutting `glacial-icecap-v1` L0 tile generation time from `12.34 ms` down to **`7.31 ms`** (`-40.8%`).
- **`packages/worldgen/src/generators/dunes-icecap.test.ts`:**
  - Added peak-to-neighbor slope gradient regression guards across both coarse CDLOD (`L3`, `8 m` step, `< 1.75`) and fine (`L0`, `1 m` step, `< 2.0`) tiles.

## Verification

- `node tools/check/src/cli.ts`: **PASS (16/16)**
- `./node_modules/.bin/biome check packages/worldgen/src/generators/`: **PASS (26 files, 0 issues)**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/generators/`: **PASS (8/8 files, 29/29 tests)** (`glacial-icecap-v1 L0 = 7.31 ms` vs `20 ms` real budget)
