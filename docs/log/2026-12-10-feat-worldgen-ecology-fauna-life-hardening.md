# 2026-12-10 — `@arcward/worldgen` Ecology, Fauna & Life Profiles Hardening

Tool / model: `[antigravity gemini-4-neon]`
Branch: `antigravity/feat-worldgen-ecology-fauna-life-hardening`

## What I did

Hardened four sibling profile/Option B coordinate modules across `@arcward/worldgen` (`packages/worldgen/src/{ecology,fauna,life}/**`) in one cohesive PR:

1. **Ecology (`ecology/profiles.ts`):**
   - Fixed real prototype-leak bug in `resolveGeneratorEcologyProfile()` (`'toString'`, `'constructor'`, `'__proto__'`, `'valueOf'` previously returned `Object.prototype` functions) via `typeof === 'string'` + `.trim().toLowerCase()` + `Object.hasOwn` (returning frozen neutral fallback preserving original trimmed case for unknown IDs).
   - Exported `MAX_ECOLOGY_OPTION_B_PAIRS = 12` capping `oneillEcologyBandPairCount()` and normalizing trimmed lowercase `'oneill-banded-v1'`.
   - Exported overflow- and precision-safe `wrapEcologyAbsS(ts0, s, circumferenceM)` (`TILE_BASE_M`, exact modular reduction whenever `|ts0| > 1e13` or `|s| > 1e15` so `s` is never swallowed at `ts0 = 1e305`, `-0 -> 0`) wired into `isEcologyPosInOneillWindow()`; guarded subnormal `c` in `isOneillOptionBWindowAtS()` and rejected array `spec`/`pos`.

2. **Fauna (`fauna/profiles.ts`):**
   - Fixed real prototype-leak bug in `resolveGeneratorFaunaProfile()` via `typeof === 'string'` + `.trim().toLowerCase()` + `Object.hasOwn`.
   - Exported `MAX_FAUNA_OPTION_B_PAIRS = 12` capping `oneillFaunaBandPairCount()` and normalizing trimmed lowercase `'oneill-banded-v1'`.
   - Exported precision- & overflow-safe `wrapFaunaAbsS(ts0, s, circumferenceM)` wired into both `isFaunaPosInOneillWindow()` and `isFaunaRingPosInOneillWindow()`, rejecting array `spec`/`pos`.

3. **Life Placement (`life/placement/profiles.ts`):**
   - Fixed real prototype-leak bug in `getGeneratorCanopyProfile()` (`'toString'`/`'constructor'` previously returned `Object.prototype` functions instead of `null`) via `typeof === 'string'` + `.trim().toLowerCase()` + `Object.hasOwn`.
   - Fixed real extreme-`ts0` false-window bug in `isPlantPosInOneillOptionBWindow()` (previously `absS(pos)` overflowed/lost precision at `ts0 = 1e305`, falsely marking land strips as glass bays) via exported `wrapPlantAbsS(ts0, s, circumferenceM)`.
   - Exported `MAX_PLANT_OPTION_B_PAIRS = 12`, normalized trimmed lowercase `'oneill-banded-v1'`, guarded `!Number.isFinite(bandPairs)` in `isOptionBPhaseInWindow()`, and rejected array `spec`/`pos`.

4. **Tree of Life (`life/tree-of-life/profiles.ts`):**
   - Fixed real `ts0 = 1e305` overflow/precision bug in `isBiospherePosInOneillOptionBWindow()` via exported `wrapBiosphereAbsS(ts0, s, circumferenceM)` and guarded subnormal `c` margin math.
   - Exported `MAX_BIOSPHERE_OPTION_B_PAIRS = 12`, normalized trimmed lowercase IDs in `resolveBiosphereOptionBBandPairs()`, `hasCuratedBiosphereProfile()`, and `resolveBiosphereProfile()` (preserving original trimmed case on fallback), and rejected array `spec`/`pos`.

5. **Tests (`ecology/profiles.test.ts`, `fauna/profiles.test.ts`, `life/placement/profiles.test.ts`, `life/tree-of-life/profiles.test.ts`):**
   - Added unit regression tests covering prototype-key leak prevention, Option B pair caps, trimmed mixed-case IDs, extreme `ts0 = 1e305` wrap precision (verifying both land AND window strips accurately at `ts0 = 1e305`), and array/subnormal guards.

## Checks & measurements

- `./node_modules/.bin/biome check` (`8` touched TS files): **0 issues**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/ecology/ src/fauna/ src/life/`: **23/23 files, 128/128 PASS in `3.86 s`**
  - `worldgen-ecology-optionb`: `0.5057 ms` / 4,096 checks (`< 5.0 ms` CI cap)
  - `worldgen-fauna-optionb`: `0.5107 ms` / 4,096 checks (`< 5.0 ms` CI cap)
  - `worldgen-life-profiles`: `0.1967 ms` / 4,096 checks (`glassTileSkip = 0.00029 ms/tile`)
  - `tree-of-life-profiles`: `0.611 ms` / 4,000 lookups (`< 20 ms` CI cap)
  - All WASM parity & golden hash suites PASS (`migration-wasm 7.11x–10.39x`, `tree-of-life-wasm 6.02x–7.28x`, `life-pass2-wasm 7.91x`)
