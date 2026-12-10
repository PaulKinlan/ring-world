# 2026-12-10 — `@arcward/worldgen` Features, Lore & Weather Profiles Hardening

Tool / model: `[antigravity gemini-4-neon]`
Branch: `antigravity/feat-worldgen-features-lore-weather-hardening`

## What I did

Hardened four sibling profile and Option B coordinate modules across `@arcward/worldgen` (`packages/worldgen/src/{features,lore,weather}/**`) in one cohesive PR:

1. **Features (`features/profiles.ts`):**
   - Fixed real prototype-leak bug in `getGeneratorFeatureProfile()` (`'toString'`/`'constructor'`/`'__proto__'` previously returned `Object.prototype` functions instead of `null`) via `typeof === 'string'` + `.trim().toLowerCase()` + `Object.hasOwn`.
   - Exported `MAX_FEATURE_OPTION_B_PAIRS = 12` and precision-safe `wrapFeatureAbsS(ts0, s, circumferenceM)` (`TILE_BASE_M`, exact modular reduction whenever `|ts0| > 1e13` or `|s| > 1e15`, `-0 -> 0`) wired into `isFeaturePosInOneillOptionBWindow()`.
   - Guarded `!Number.isFinite(bandPairs)` in `isFeaturePhaseInOptionBWindow()` and `isFeatureSpanEntirelyInOptionBWindow()`, normalized trimmed mixed-case generator IDs, and rejected array `spec`/`pos`.

2. **Lore (`lore/{profiles,option-b}.ts`):**
   - Fixed real prototype-leak bug in `resolveGeneratorLoreProfile()` via `typeof === 'string'` + `.trim().toLowerCase()` + `Object.hasOwn` (preserving original trimmed case for unknown fallback IDs), and hardened `hasCuratedLoreProfile()` & `resolveLoreProfileForSpec()`.
   - Exported `MAX_LORE_OPTION_B_PAIRS = 12` and precision-safe `wrapLoreAbsS(ts0, s, circumferenceM)` wired into both `isLoreRingPosInOneillOptionBWindow()` and `groundLoreSitePos()`.
   - Guarded `!Number.isFinite(bandPairs)` in `isLorePhaseInOptionBWindow()`, normalized trimmed mixed-case `'oneill-banded-v1'`, rejected array `spec`/`pos`, and normalized `-0 -> 0` in `snapLoreAbsSToOneillLandStrip()`.

3. **Weather (`weather/profiles.ts`):**
   - Fixed real prototype-leak bug in `resolveGeneratorWeatherProfile()` (`'toString'`/`'constructor'`/`'__proto__'` previously returned `Object.prototype` functions, poisoning weather samples with `NaN`) via `typeof === 'string'` + `.trim().toLowerCase()` + `Object.hasOwn`.
   - Exported `MAX_WEATHER_OPTION_B_PAIRS = 12`, honored explicit Option A (`bands < 2 -> 0`), normalized trimmed mixed-case generator IDs, and rejected array `spec`/`pos`.
   - Exported precision-safe `wrapWeatherAbsS(ts0, s, circumferenceM)` wired into `isWeatherPosInOneillWindow()`.

4. **Tests (`features/profiles.test.ts`, `lore/option-b.test.ts`, `weather/profiles.test.ts`):**
   - Added regression tests covering prototype-key leak prevention, Option B pair caps, trimmed mixed-case IDs, extreme `ts0 = 1e305` wrap precision (both land & window strips), `groundLoreSitePos` at `ts0 = 1e305`, and array/non-finite guards.

## Checks & measurements

- `./node_modules/.bin/biome check` (`7` touched TS files): **0 issues**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/features/ src/lore/ src/weather/`: **13/13 files, 66/66 PASS**
  - `worldgen-features-profiles`: `optionB(4096) = 0.1769 ms`, `glassFeaturesNear = 0.0032 ms/call`
  - `worldgen-lore-optionb`: `check(4096) = 0.1955 ms`, `snap(4096) = 0.2061 ms`
  - `weather-profiles`: `Option B weatherInto(2048) = 1.263 ms` (`< 60 ms` CI cap)
  - All golden hashes & WASM parity suites PASS (`lore 5.42x`, `weather 3.96x–4.80x`, `features 2.25x–3.70x`)
