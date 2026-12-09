# 2026-12-09 — Fix `#1839`: Guard `worldgen/caves` `normaliseCaveTS` overflow, degenerate `RingContext`, WASM/batch output bounds & off-ring entrance scans

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-world` swarm builder)
- **Issue:** `#1839`
- **Branch:** `antigravity/fix-1839-worldgen-caves-guards`
- **Owned files touched:**
  - `packages/worldgen/src/caves/types.ts`
  - `packages/worldgen/src/caves/entrances.ts`
  - `packages/worldgen/src/caves/sdf.ts`
  - `packages/worldgen/src/caves/wasm/runtime.ts`
  - `packages/worldgen/src/caves/wasm.test.ts`
  - `docs/log/2026-12-09-fix-1839-worldgen-caves-guards.md`

## Root Causes & Changes

1. **Float64 overflow & degenerate divisor guards (`packages/worldgen/src/caves/types.ts`):**
   - `normaliseCaveTS` previously summed `nTs0 += carry` directly, overflowing `1.79e308 + carry` to `Infinity` and causing `floorMod(Infinity, tilesAround0)` to return `NaN`. Preserved the 100% bit-exact fast path when `nTs0 + carry` is finite, with modular fallback `floorMod(nTs0, tilesAround0) + floorMod(carry, tilesAround0)` on overflow, and guarded non-finite/non-positive `tilesAround0` and `periodCells` in `normaliseCaveTS` / `wrapCellCoord`.
2. **Degenerate `RingContext`, output bounds & cache commit order (`packages/worldgen/src/caves/sdf.ts`):**
   - Added `isValidCaveRingContext(ctx)` across `caveSampleIntoTs`, `caveSampleIntoWithWasm`, and `evalCaveColumnDensitiesInto` so degenerate `tilesAround0 <= 0` or `halfWidthM <= 0` resets outputs cleanly without poisoning module-level column caches.
   - Validated `!outDensity || !Number.isSafeInteger(count) || count <= 0 || !Number.isSafeInteger(outOffset) || outOffset < 0 || outOffset + count > outDensity.length` in `evalCaveColumnDensitiesInto`.
   - Evaluated `sampleEntranceCylinderAt` ahead of mutating `lastColCtx` in `resolveColumnState`.
3. **WASM runtime bounds, view refresh & trap fallback (`packages/worldgen/src/caves/wasm/runtime.ts`):**
   - Validated safe-integer `count`/`outOffset`/`outDensity.length` and capped `MEM_BASE_OUTPUT + count * 8 <= MAX_WASM_OUTPUT_BYTES` (`16 MiB`) in `evalCaveColumnDensitiesWasm`.
   - Checked `refreshViewsIfGrown(rt)` inside `try/catch` before writes in both `caveSampleIntoWasm` and `evalCaveColumnDensitiesWasm`, and wrapped WASM exports in `try/catch` returning `false` for transparent fallback to bit-exact TS.
4. **Degenerate `RingContext` & off-ring cross-width bounds (`packages/worldgen/src/caves/entrances.ts`):**
   - Guarded degenerate `ctx` in `caveEntrancesNear`.
   - Clamped `[minIu, maxIu]` in `collectGridEntrances` to the ring's physical cross-width band (`±(halfWidthM + cellM + MAX_ENTRANCE_RADIUS_M)`) so extreme off-ring `centre.u` (`1e20`) exits in O(1) instead of iterating up to ~160k doomed cells.
   - Early-returned `null` in `sampleEntranceCylinderAt` when `Math.abs(u) > ctx.halfWidthM + STARWELL_CELL_M`.

## Verification & Measurements

- **TDD regression test:** Added `#1839` test in `packages/worldgen/src/caves/wasm.test.ts` (confirmed failing before the fix on `normaliseCaveTS(0, 10, 5, tsOut)` yielding `[NaN, 5]`, passing after the fix).
- **Unit, golden & WASM parity tests:** `pnpm --filter @arcward/worldgen exec vitest run --project node src/caves/` — **3/3 files, 12/12 PASS** (`3.85 s`), including `golden.test.ts` (zero golden drift across all 5 ring classes).
  - Budget (`@arcward/perfkit` `measureBudget`): `caveSampleInto = 0.986 us/sample` (budget `1.5 us`), `18^3 chunk TS = 1.454 ms` (budget `2.5 ms`), `18^3 chunk WASM batch = 0.379 ms` (`3.11×` speedup vs `1.180 ms` TS point).
- **Typecheck:** `pnpm --filter @arcward/worldgen run typecheck` — **PASS**.
- **Lint:** `pnpm --filter @arcward/worldgen run lint` — **PASS** (`biome check .`, 269 files, 0 errors/warnings).
- **Repo checks:** `node tools/check/src/cli.ts` — **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
