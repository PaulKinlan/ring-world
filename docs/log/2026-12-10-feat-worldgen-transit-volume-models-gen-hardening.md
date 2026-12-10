# 2026-12-10 — `@arcward/worldgen` Transit, Volume, Models & Generators Hardening

Tool / model: `[antigravity gemini-4-neon]`
Branch: `antigravity/feat-worldgen-transit-volume-models-gen-hardening`

## What I did

Hardened the final four `@arcward/worldgen` profile, Option B, and generator dispatch subsystems (`packages/worldgen/src/{transit,volume,models,generators}/**`) in one cohesive PR:

1. **Models (`models/option-b.ts`):**
   - Fixed real prototype-leak bug in `resolveGeneratorModelSiteProfile()` (`'toString'`/`'constructor'`/`'__proto__'` previously returned `Object.prototype` functions, poisoning `sites.ts` with `NaN`) via `typeof === 'string'` + `.trim().toLowerCase()` + `Object.hasOwn`.
   - Exported `MAX_MODEL_SITE_OPTION_B_PAIRS = 12` and precision-safe `wrapModelSiteAbsS(ts0, s, circumferenceM)` (`TILE_BASE_M`, exact modular reduction whenever `|ts0| > 1e13` or `|s| > 1e15`, `-0 -> 0`) wired into `isModelSitePosInOneillWindow()`.
   - Honored explicit Option A (`bands < 2 -> 0`), normalized trimmed mixed-case IDs, and rejected array `spec`.

2. **Transit (`transit/{option-b,profiles}.ts`):**
   - Exported `MAX_TRANSIT_OPTION_B_PAIRS = 12` and precision-safe `wrapTransitAbsS(ts0, s, circumferenceM)` wired into `isTransitRingPosInOneillOptionBWindow()`.
   - Guarded `!Number.isFinite(bandPairs)` in `isTransitPhaseInOptionBWindow()` and `maxTransitOptionBSnapM()`, normalized trimmed mixed-case IDs across `option-b.ts` and `profiles.ts`, rejected array `spec`/`pos`, and normalized `-0 -> 0` in `snapTransitAbsSToOneillLandStrip()`.

3. **Volume (`volume/profiles.ts`):**
   - Exported `MAX_VOLUME_OPTION_B_PAIRS = 12` and precision-safe `wrapVolumeAbsS(ts0, s, circumferenceM)` wired into `isVolumePosInOneillOptionBWindow()` (with subnormal `c` margin guard).
   - Normalized trimmed mixed-case IDs in `resolveVolumeOptionBBandPairs()`, `hasCuratedSubsurfaceProfile()`, and `resolveSubsurfaceProfile()` (preserving original trimmed case on fallback) and rejected array `spec`/`pos`.

4. **Generators (`generators/{registry,dispatch}.ts`):**
   - Rejected array generators/specs, control-character IDs (C0/DEL/C1), and oversized IDs (`> 128` chars) in `registerWorldGenerator()`.
   - Added trimmed lowercase built-in fallback across `hasWorldGenerator()`, `getWorldGenerator()`, `unregisterWorldGenerator()` (protecting `'ring-v1'` case-insensitively), and `resolveNonDefaultGenerator()`.

5. **Tests (`transit/option-b.test.ts`, `volume/profiles.test.ts`, `models/option-b.test.ts`, `generators/dispatch.test.ts`):**
   - Added unit regression tests covering prototype-key leak prevention, Option B pair caps, extreme `ts0 = 1e305` wrap precision (both land & window strips), trimmed mixed-case resolution, and array/control-char/oversized-ID guards.

## Checks & measurements

- `./node_modules/.bin/biome check` (`10` touched TS files): **0 issues**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/transit/ src/volume/ src/models/ src/generators/dispatch.test.ts src/generators/generators.test.ts`: **13/13 files, 86/86 PASS in `4.78 s`**
  - `worldgen-transit-optionb`: `check(4096) = 0.0946 ms`, `snap(4096) = 0.2061 ms`
  - `volume-profiles`: `4000 lookups = 0.686 ms` (`< 20 ms` CI cap)
  - `worldgen-models-optionb`: `check(4096) = 0.1018 ms` norm (`< 5.0 ms` CI cap)
  - All golden hashes & WASM parity suites PASS (`transit 2.88x`, `sites 4.21x–6.91x`, `volume 8.37x–14.04x`)
