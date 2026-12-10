# 2026-12-09 — M3 Living Ring Species & Migration Ecology Depth

**Agent:** `[antigravity hydrogen-l-tf-high]`
**Branch:** `antigravity/feat-m3-living-ring-ecology-migration-depth`

## What Was Done

1. **Ecology Local Diagnostics Enrichment (`packages/sim/src/ecology/`)**
   - Extended `EcologyLocalSample` and `createEcologyLocalSample` in `packages/sim/src/ecology/types.ts` with `migrationGradS`, `migrationGradU`, `seedMigrationBiasRad`, `biomeTempC`, and `biomeWetness`.
   - Populated all five fields zero-allocation inside `populateLocalSample` (`packages/sim/src/ecology/state.ts`) from neighbor cell biomass-health deltas penalized by `damageQ16`, deterministic 64-bit ring `seed` + seasonal phase mixing, and seasonally adjusted `baseTempC` (deci-Celsius) / `baseWetnessQ16`, preserving `#3883`'s Option B glass-bay & sterile/vacuum zero-biomass honesty and keeping `stepEcologySim` byte-identical to `stepEcologyGrid`.
   - Added unit test coverage in `packages/sim/src/ecology/ecology.test.ts` verifying seed-dependent migration bias, biomass/damage gradient direction, and biome microclimate bounds alongside Option B/sterile honesty.

2. **Fauna Weather, Shadow-Square & Seed/Species Migration Depth (`packages/sim/src/fauna/`)**
   - Added `FaunaWeatherSample`, `FaunaWeatherProvider`, and `setFaunaWeatherProvider`, plus additive snapshot diagnostics (`weatherLinked`, `terminatorPhase`, `migrationBiasRad`) in `packages/sim/src/fauna/{types,state,public}.ts`.
   - Wired pre-allocated climate (`climateInto`) and microclimate sync into `stepFauna` (consuming explicit `setFaunaWeatherProvider` overrides or live `getTerminatorWeatherState(world)` when `?flags=terminator-weather` is enabled, plus immediate light-sample refresh on clock jumps so day/terminator/night elevation transitions never lag behind tick cadence).
   - Upgraded `steerResidentHerdsSeasonalAndBeckon` (`packages/sim/src/fauna/state.ts`) with:
     - species `seasonPeak` + deterministic ring-seed/species/herd azimuth corridors,
     - live `?flags=ecology` guild-weighted resource/damage gradient attraction via cached `speciesEcoSlot`,
     - biome thermal/moisture comfort and wind/storm responses (`glider` tailwind soaring vs surface/burrower storm sheltering),
     - shadow-square day/night/penumbra activity cycle modulation (`crepuscular`, `diurnal`, `nocturnal`, `continuous`),
     - preservation of O'Neill Option B glass exclusion and bit-exact WASM/TS parity inside `stepCreaturesInPlace`.
   - Added `packages/sim/src/fauna/migration.test.ts` covering seed replay determinism, shadow-square day/night/terminator elevation tracking, `?flags=terminator-weather` auto-linking & storm/wind steering, live `?flags=ecology` gradient attraction, Option B glass safety under cross-glass wind, and `@arcward/perfkit` budget verification.

## Measurements

- **`@arcward/sim` CPU budget (`packages/sim/src/ecology/ecology.test.ts`):** `17.4 us/tick` (factor `1.00`, real budget `0.25 ms/tick`).
- **`@arcward/sim` CPU budget (`packages/sim/src/fauna/migration.test.ts`, 192 active creatures, Opt-B + weather active):** `0.1140 ms/tick` normalized (`0.1279 ms` raw, factor `1.65`, real budget `0.40 ms/tick`, 10x CI cap `4.0 ms`).
- **Existing `@arcward/sim` fauna budget (`packages/sim/src/fauna/fauna.test.ts`):** `0.2733 ms/tick` (factor `1.00`, real budget `0.40 ms/tick`).
- **Verification (rebased onto `origin/main` `8edf49d4e`):** `biome check` (`7/7` `.ts` files, `0` fixes), `tsc --noEmit -p packages/sim/tsconfig.json`, `--repeats 25` `src/fauna/migration.test.ts src/fauna/fauna.test.ts`, full `@arcward/sim` node vitest (`ecology.test.ts` `11/11`, `fauna/wasm/wasm.test.ts` `3/3`), `tools/check`, `@arcward/tool-check`, and `@arcward/web` Vite build.

## Left Unfinished

- None on this branch; ready for PR review and `@verifier` audit.
