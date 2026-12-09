# 2026-12-09 — `fix-2073-web-overview-plants-tinter-guards`

- **Agent / Model:** `antigravity gemini-4-neon` (swarm worker `contracts`)
- **Issue:** `#2073` (`bug(web/overview-plants): fix maxRings NaN cache leak, sanitize options, fail-closed tintBand & isolate bridge teardown`)
- **Branch:** `antigravity/fix-2073-web-overview-plants-tinter-guards`

## What changed

Strictly inside `apps/web/src/overview-plants/{tinter.ts,tinter.test.ts}`:

1. **`apps/web/src/overview-plants/tinter.ts`:**
   - Guarded nullish `opts` in `createOverviewPlantsTinter()` and sanitized `maxCells` (`>= 1`), `warmupSteps` (`>= 0`), and `maxRings` (`>= 0`) — fixing `maxRings: NaN` bypassing `while (cache.size > NaN)` (unbounded memory leak) and skipping cache insertion cleanly when `maxRings === 0`.
   - Isolated `obs.event()` telemetry throws inside `getOrBuild()`.
   - Added `isValidOverviewBand()` and fail-closed `try/catch` guards around `ringKey()`, `getOrBuild()`, and `applyOverviewPlants()` in `tintBand()`, plus `target.albedo`/`target.heights`/`target.rows` validation in `canReuseTarget()` and `dirtyRows` finiteness validation.
   - Hardened `attachOverviewPlantsRenderBridge()` against nullish `scope`/`target`/`ev?.data`, isolated throwing `target.setOverviewPlantsEnabled()`, and made `detach()` idempotent with `try/catch` around `removeEventListener()`.

2. **`apps/web/src/overview-plants/tinter.test.ts`:**
   - Added regression tests for null/`NaN`/negative/`0` options (verifying cache eviction and zero-cache behavior), throwing `obs.event()`, nullish/degenerate `spec`/`base`/mismatched `target.heights`/malformed `dirtyRows`, and throwing/idempotent bridge lifecycle.

## Checks & measurements

- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/web run typecheck` (browser + node): **PASS**
- `pnpm --filter @arcward/web exec biome check src/overview-plants`: **PASS** (`2` files, `0` issues)
- `pnpm --filter @arcward/web exec vitest run src/overview-plants/tinter.test.ts`: **PASS** (**1/1 file, 5/5 tests**, `694 ms`; `coldPrep+tint = 18.00 ms` vs `40 ms` budget, `warmTint = 0.54 ms` vs `5 ms` budget)
- `pnpm --filter @arcward/web run build`: **PASS** (`722 ms`)
