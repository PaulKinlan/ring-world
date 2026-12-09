# 2026-12-09 — Fix `#1858` (`@arcward/worldgen` models prototype condition lookup, non-finite belt/chance inputs, standingHeight/ctx guards & scratch cleanup)

- **Tool / Model:** `[antigravity gemini-4-neon]`
- **Issue:** `#1858`
- **Branch:** `antigravity/fix-1858-worldgen-models-guards`

## What changed

1. **`packages/worldgen/src/models/sites.ts`:**
   - **`seedsFor()`**: uses `Object.hasOwn(MODEL_SITE_RULES, spec.condition)` so prototype keys (`'toString'`) fall back cleanly to `weathered` instead of poisoning `clusterChanceAt()` with `NaN`; guards degenerate `circumferenceM <= 0`.
   - **`settlementBeltAt()` & `clusterChanceAt()`**: guards non-finite `sAbs`/`cs`/`cu` and degenerate `beltCellsAround`/`cellsAround`/`invHalfWidthM`; wraps extreme finite `sAbs`/`cs` (`1e308`) modulo ring circumference/cells; flips `if (uRel >= 1)` to `if (!(uRel < 1)) return 0` so `NaN` `uRel` cannot bypass the rim check.
   - **`standingHeight()`**: rejects non-finite (`NaN`/`Infinity`) footprint ground heights (`!Number.isFinite(h*)`) and flips slope comparisons to `!(... <= ...)` so `NaN` slopes are rejected cleanly (incorporating `@contracts`'s catch from `#2045`/`#2047`).
   - **`modelSitesFor()` & `wrapAngle()`**: throws descriptive `RangeError` for null/non-object `key`, guards degenerate `circumferenceM <= 0` / `halfWidthM <= 0`, clears module-level `candidates.length = 0` inside `try/finally`, and wraps arbitrary finite angles via `floorMod(a, TWO_PI)`.
2. **`packages/worldgen/src/models/sites.test.ts`:**
   - Added deterministic regression coverage for null `key`, non-finite & `1e308` `settlementBeltAt`/`clusterChanceAt`, unwrapped negative `cs`, prototype condition `'toString'`, and degenerate `RingContext` dimensions.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/worldgen typecheck`: **PASS**
- `pnpm --filter @arcward/worldgen exec biome check .`: **PASS** (`269` files, `0` issues)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/models/`: **PASS** (`1/1` file, `14/14` tests)
