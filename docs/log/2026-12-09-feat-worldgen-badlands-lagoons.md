# 2026-12-09 — Pluggable `badlands-hoodoos-v1` & `glacial-lagoons-v1` World Generators (`18 -> 20` Built-In)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Related issue:** `Refs #2219`
- **Branch:** `antigravity/feat-worldgen-badlands-lagoons`

## What was built

Expanded Arcward's built-in pluggable world generator catalog in `@arcward/worldgen` from 18 to **20** generators, strictly inside `packages/worldgen/src/generators/**` (zero edits to existing generators, `packages/core`, `apps/`, or `pnpm-lock.yaml`):

1. **`badlands-hoodoos-v1` ("Painted Badlands & Hoodoos")** (`packages/worldgen/src/generators/badlands-hoodoos-v1.ts`):
   - Bryce-Canyon stratified terracotta/ochre/sienna sandstone benches (`smoothStrataSteps`, strictly monotonic C1 4-tier profile), eroded fluted hoodoo pillars (`~2,200 m` open / `~1,150 m` cylinder broad 1-octave base with widened talus shoulders for needle-free CDLOD slopes), incised dry arroyos (`gullyPeriodS` strictly even), rare shaded tinaja desert pools, and sweeping red-rock flats.
   - Pure deterministic `@arcward/detmath` + `@arcward/noise` (zero banned `Math.*`), strictly even `hoodooCellPeriodS` & `gullyPeriodS`, capped 4-octave local scree detail (`< 1.6 us/call`), module-scoped `Float64Array` column scratch matching `evalBadlandsSample` term-for-term, and scale-aware `rim` / `caps` amplitudes.
2. **`glacial-lagoons-v1` ("Iceberg Glacial Lagoons")** (`packages/worldgen/src/generators/glacial-lagoons-v1.ts`):
   - Jökulsárlón serrated alpine moraines & calving glacier headwalls (`~1,900 m` open / `~1,050 m` cylinder smooth CDLOD bases) emptying into deep proglacial lagoons (`-6..-18 m`, pairing directly with `?flags=iceberg-drift` & `?flags=glacier-calving`), framed by braided outwash plains and sculpted coastal barrier spits (`spitPeriodS` strictly even).
   - Pure deterministic math, capped 4-octave local gravel detail (`< 1.5 us/call`), module-scoped column scratch, and scale-aware amplitudes.
3. **Registry, Exports & Tests** (`packages/worldgen/src/generators/{registry,public,badlands-lagoons.test}.ts`):
   - Registers & exports `badlandsHoodoosV1Generator` and `glacialLagoonsV1Generator` (**20** built-in generators total); unit tests pin live dispatch across all 20 generators, biome distributions, 24-slice open + 16-slice cylinder `s = 0 / C` C0 wrap continuity (`< 0.25 m`), tile seam & pointwise parity, CDLOD L3 (`< 2.0`) & L0 (`< 2.2`) slope guards, cylinder overview & capsule sweep, and Rule-9 `heightAt` + L0 tile budgets.

## What was learned

- Initial `badlands-hoodoos-v1` L0 tile slope hit `3.45 m/m` where `benchMask` (`smoothStrataSteps`) and `hoodooMask` (`ridged2`) compounded on the same `1,750 m` ridge flank; widening `hoodooCellPeriodS` to `2,200 m` open / `1,150 m` cylinder and softening the smoothstep shoulders brought L0 slope cleanly below `2.2` while preserving `> 220 m` badland spires. Capping local scree/gravel detail to `4` octaves also brought both generators' `heightAt` strictly below `< 2.0 us/call` and L0 tile gen below `< 6 ms`.

## Verification

- `node tools/check/src/cli.ts`: **PASS (16/16)**
- `./node_modules/.bin/biome check packages/worldgen/src/generators/`: **PASS (44 files, 0 issues)**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/generators/badlands-lagoons.test.ts`: **PASS (1/1 file, 3/3 tests, 630 ms)**
  - `badlands-hoodoos-v1`: `heightAt = 1.513 us/call` (real budget `2.0 us`), `L0 tile = 5.94 ms` (real budget `20 ms`)
  - `glacial-lagoons-v1`: `heightAt = 1.431 us/call` (real budget `2.0 us`), `L0 tile = 5.73 ms` (real budget `20 ms`)
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/generators/`: **PASS (14/14 files, 52/52 tests, 4.46 s)**
