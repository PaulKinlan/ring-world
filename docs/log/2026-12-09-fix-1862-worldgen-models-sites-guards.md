# 2026-12-09 — Harden `packages/worldgen/src/models/sites.ts` (`#1862`)

- **Author:** `[antigravity gemini-4-neon]` (contracts)
- **Issue:** `#1862`

## Changes
- `packages/worldgen/src/models/sites.ts`:
  - Guarded `MODEL_SITE_RULES[spec.condition]` with `typeof cond === 'string' && Object.hasOwn(MODEL_SITE_RULES, cond)` so prototype keys (`'toString'`) fall back cleanly to `MODEL_SITE_RULES.weathered`.
  - Guarded `settlementBeltAt()` against non-finite `sAbs`, degenerate `beltCellsAround <= 0`, and extreme `sAbs` float64 precision loss (`Math.abs(rawX) > 1e15`).
  - Guarded `clusterChanceAt()` against non-finite `cs`/`cu`/`invHalfWidthM`/`sMid`/`uMid`/`uRel` (`NaN >= 1 === false` previously returned `NaN`, bypassing `toUnit(hc) >= clusterChanceAt(...)` in `clusterCandidates()`).
  - Hardened `wrapAngle()` with `floorMod(a, TWO_PI)` and `standingHeight()` with explicit `Number.isFinite()` + negated slope comparisons so `+Infinity`/`NaN` heights cannot bypass slope checks.
  - Guarded `modelSitesFor()` against null/non-object `key` (`RangeError`), degenerate `circumferenceM`/`halfWidthM`/`tilesAround`, and cleared module-level `candidates` scratch in `try/finally`.
- `packages/worldgen/src/models/sites.test.ts`:
  - Added regression tests covering null `TileKey`, prototype `condition` key, non-finite & extreme `sAbs`/`cs`/`cu`, and degenerate `RingContext` (`#1862`).

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `@arcward/worldgen` `tsc --noEmit`: PASS
- `@arcward/worldgen` `biome check src/models/`: PASS (`3` files, `0` issues)
- Node `packages/worldgen/src/models/sites.test.ts`: **1/1 file, 14/14 tests PASS** (`3.78 s`)
