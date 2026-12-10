# 2026-12-10 — `@arcward/worldgen` Climate & Water Prototype-Leak, Option B Cap & `ts0 = 1e305` Overflow Hardening (🏆 Milestone `#140`)

- **Tool / model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
- **Branch:** `antigravity/feat-worldgen-climate-water-proto-overflow-hardening`
- **Owned files touched:**
  - `packages/worldgen/src/climate/profiles.ts`
  - `packages/worldgen/src/climate/climate.ts`
  - `packages/worldgen/src/climate/profiles.test.ts`
  - `packages/worldgen/src/water/profiles.ts`
  - `packages/worldgen/src/water/water-at.ts`
  - `packages/worldgen/src/water/profiles.test.ts`
  - `docs/log/2026-12-10-feat-worldgen-climate-water-proto-overflow-hardening.md`

## What changed & bugs fixed

1. **`packages/worldgen/src/climate/profiles.ts`:**
   - **Fixed real prototype-leak bug in `resolveGeneratorClimateProfile()`:** Replaced bare `GENERATOR_CLIMATE_PROFILES[generatorId]` lookup (which returned `Object.prototype.toString` for `'toString'`/`'constructor'`, poisoning `ringClimate()` with `NaN`!) with `typeof generatorId === 'string'`, `.trim().toLowerCase()`, and `Object.hasOwn`. Applied matching normalization in `hasCuratedClimateProfile()`.
   - **Option B band-pair cap & normalization:** Exported `MAX_CLIMATE_OPTION_B_PAIRS = 12` capping `oneillClimateBandPairCount()`, honored explicit Option A (`bands < 2 -> 0`), normalized trimmed mixed-case `'oneill-banded-v1'`, and rejected array specs.
   - **Overflow-safe multi-tile wrap:** Exported `wrapClimateAbsS(ts0, s, circumferenceM)` and wired it into `isClimatePosInOneillWindow()` so extreme `ts0 = 1e305` wraps modularly via `TILE_BASE_M` instead of overflowing to `Infinity`.
2. **`packages/worldgen/src/climate/climate.ts`:**
   - Rejected arrays on `ctx`, `ctx.spec`, and `out` in `ringClimate()` and `climateInto()`, and validated `Float32Array`/`Float64Array` buffers in `marchRow()` and `marchAcross()`.
3. **`packages/worldgen/src/water/profiles.ts` & `packages/worldgen/src/water/water-at.ts`:**
   - Exported `MAX_WATER_OPTION_B_PAIRS = 12` and overflow-safe `wrapWaterAbsS(ts0, s, circumferenceM)` wired into `isWaterPosInOneillOptionBWindow()`.
   - Normalized trimmed mixed-case generator IDs and guarded non-string inputs across `resolveWaterOptionBBandPairs()`, `resolveGeneratorHydrologyProfile()`, `hasCuratedHydrologyProfile()`, and `resolveHydrologyProfileForSpec()`, honored explicit Option A (`bands < 2 -> 0`), guarded `!Number.isFinite(bandPairs)` in `isWaterPhaseInOptionBWindow()`, and rejected array `spec`/`pos`/`ctx` across `profiles.ts` and `createWater()`.
   - Normalized `-0 -> 0` on `surfaceM`/`depthM`/`flowS`/`flowU` in `water-at.ts`.
4. **Tests (`packages/worldgen/src/climate/profiles.test.ts`, `packages/worldgen/src/water/profiles.test.ts`):**
   - Added regression tests for prototype keys (`'toString'`, `'constructor'`, `'__proto__'`, `'valueOf'`), mixed-case/non-string generator IDs, `bands = 1e9` capping, explicit Option A `bands = 1`, `ts0 = 1e305` modular wrap, and array/non-TypedArray rejection.

## Verification

- `pnpm exec biome check` (`6` touched files): **0 issues**
- `pnpm exec tsc -p packages/worldgen/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/worldgen` Node Vitest (`src/climate/ src/water/`): **16/16 files, 106/106 PASS (`2.44 s`; climate WASM `7.78x`/`3.78x`, water WASM `2.52x`–`10.82x`, `climateInto: 101 ns/sample`)**
