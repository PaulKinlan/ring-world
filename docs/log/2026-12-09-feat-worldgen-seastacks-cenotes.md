# 2026-12-09 — Pluggable `sea-stacks-v1` & `limestone-cenotes-v1` World Generators (`20 -> 22` Built-In)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Related issue:** `Refs #2219`
- **Branch:** `antigravity/feat-worldgen-seastacks-cenotes`

## What was built

Expanded Arcward's built-in pluggable world generator catalog in `@arcward/worldgen` from 20 to **22** generators, strictly inside `packages/worldgen/src/generators/**` + session log (zero edits to existing generators, `packages/core`, `apps/`, or `pnpm-lock.yaml`):

1. **`sea-stacks-v1` ("Sea-Stack Headland Coast")** (`packages/worldgen/src/generators/sea-stacks-v1.ts`):
   - Dramatic Pacific-coast sculpted headlands, crescent sand coves (`covePeriodS` strictly even), terraced coastal bluffs, and isolated towering offshore sea-stacks (`~2,100 m` open / `~1,100 m` cylinder broad 1-octave base) rising straight from deep turquoise coastal bays (`-10..-28 m`).
   - Pure deterministic `@arcward/detmath` + `@arcward/noise` (zero banned `Math.*`), strictly even periodicities, capped 4-octave local detail (`< 1.5 us/call`), module-scoped `Float64Array` column scratch matching `evalSeaStacksSample` term-for-term, and scale-aware `rim` / `caps` amplitudes.
2. **`limestone-cenotes-v1` ("Turquoise Cenote Karst")** (`packages/worldgen/src/generators/limestone-cenotes-v1.ts`):
   - Sunlit Yucatán limestone plateau punctuated by deep circular/oval turquoise water-filled sinkhole cenotes (`-6..-16 m`, `~2,000 m` open / `~1,050 m` cylinder broad cellular basins) with scalloped pale limestone rim benches and lush emerald jungle basins (`beltPeriodS` strictly even).
   - Pure deterministic math, capped 4-octave local detail (`< 1.4 us/call`), module-scoped column scratch, and scale-aware amplitudes.
3. **Registry, Exports & Tests** (`packages/worldgen/src/generators/{registry,public,seastacks-cenotes.test}.ts`):
   - Registers & exports `seaStacksV1Generator` and `limestoneCenotesV1Generator` (**22** built-in generators total); unit tests pin live dispatch across all 22 generators, biome distributions, 24-slice open + 16-slice cylinder `s = 0 / C` C0 wrap continuity (`< 0.25 m`), tile seam & pointwise parity, CDLOD L3 (`< 2.0`) & L0 (`< 2.2`) slope guards, cylinder overview & capsule sweep, and Rule-9 `heightAt` + L0 tile budgets.

## Verification

- `node tools/check/src/cli.ts`: **PASS (16/16)**
- `./node_modules/.bin/biome check packages/worldgen/src/generators/`: **PASS (47 files, 0 issues)**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/generators/seastacks-cenotes.test.ts`: **PASS (1/1 file, 3/3 tests, 613 ms)**
  - `sea-stacks-v1`: `heightAt = 1.448 us/call` (real budget `2.0 us`), `L0 tile = 5.57 ms` (real budget `20 ms`)
  - `limestone-cenotes-v1`: `heightAt = 1.297 us/call` (real budget `2.0 us`), `L0 tile = 4.73 ms` (real budget `20 ms`)
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/generators/`: **PASS (15/15 files, 55/55 tests)**
