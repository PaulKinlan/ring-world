# 2026-12-09 — Fix `#1863`: Guard `worldgen/ecology` `deriveSeasonCycle` NaN/prototype keys, `stepEcologyColsWasm` bounds/trap fallback & degenerate grid dims

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-world` swarm builder)
- **Issue:** `#1863`
- **Branch:** `antigravity/fix-1863-worldgen-ecology-guards`
- **Owned files touched:**
  - `packages/worldgen/src/ecology/season.ts`
  - `packages/worldgen/src/ecology/wasm/runtime.ts`
  - `packages/worldgen/src/ecology/grid.ts`
  - `packages/worldgen/src/ecology/wasm.test.ts`
  - `docs/log/2026-12-09-fix-1863-worldgen-ecology-guards.md`

## Root Causes & Changes

1. **Non-finite & prototype-key guards in `deriveSeasonCycle` (`packages/worldgen/src/ecology/season.ts`):**
   - Guarded `spec.light.orbit.{tiltRad,dayLengthS}`, `spec.light.plates.count`, and `spec.light.artificial.condition` with `Number.isFinite` ahead of `clamp()`/`Math.max()` (preventing `NaN` propagation into `periodGameS` and all seasonal amplitudes).
   - Replaced `CONDITION_DAMPING[spec.condition] ?? 0.8` with `Object.hasOwn(CONDITION_DAMPING, spec.condition) ? CONDITION_DAMPING[spec.condition] : 0.8` so prototype keys (`'toString'`) cannot resolve to a `Function` and multiply into `NaN`.
2. **WASM runtime bounds, overflow cap & trap fallback (`packages/worldgen/src/ecology/wasm/runtime.ts`):**
   - Validated safe-integer `cols >= 1`, `rows >= 1`, `0 <= startCol`, `colCount > 0`, `startCol + colCount <= cols`, `1 <= speciesCount <= ECOLOGY_MAX_SPECIES`, `linkCount <= MAX_WASM_LINKS`, and all input/output TypedArray lengths before copying or invoking WASM.
   - Added `MAX_WASM_BYTES = 32 MiB` pre-check ahead of `align8()` so huge `rows * speciesCount` cannot overflow 32-bit bitwise `& ~7` into negative byte counts.
   - Wrapped `refreshViewsIfGrown(rt)` and `stepBandFn(...)` in `try/catch` returning `false` for transparent fallback to bit-exact pure TS.
3. **Climate NaN & degenerate layout guards (`packages/worldgen/src/ecology/grid.ts`):**
   - Guarded non-finite `climateScratch.tempC`/`wetness` and `coarse.heightM` in `createEcologyGrid` ahead of `clamp()`/`smoothstep()`.
   - Added safe-integer `cols > 0 && rows > 0` validation (`RangeError`) in `stepEcologyColsCore` and `sampleEcologyInto`.

## Verification & Measurements

- **TDD regression test:** Added `#1863` test in `packages/worldgen/src/ecology/wasm.test.ts` (confirmed failing before the fix on `deriveSeasonCycle` returning `NaN` `periodGameS` for non-finite orbital fields, passing after the fix).
- **Unit & WASM parity tests:** `pnpm --filter @arcward/worldgen exec vitest run --project node src/ecology/` — **2/2 files, 17/17 PASS**.
  - Budget (`@arcward/perfkit` `measureBudget`): `full-ring 6538×8×32 WASM = 32.5 ms` (`2.59×` vs `84.2 ms` TS, budget `200 ms`).
- **Typecheck:** `pnpm --filter @arcward/worldgen run typecheck` — **PASS**.
- **Lint:** `pnpm --filter @arcward/worldgen run lint` — **PASS** (`biome check .`, 269 files, 0 issues).
- **Repo checks:** `node tools/check/src/cli.ts` — **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
