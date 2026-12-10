# Session Log: M3-D Natural Caves, Starwells & Builders' Undercroft v2 (`packages/worldgen/src/caves/**`)

- **Date:** 2026-12-10
- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-m3-caves-undercroft-v2`
- **Scope:** Strictly inside `packages/worldgen/src/caves/{profiles.ts,types.ts,entrances.ts,sdf.ts,index.ts,public.ts,caves-v2.test.ts}` + this log (zero edits to `packages/core`, `packages/worldgen/src/generators/`, `packages/worldgen/src/ecology/`, `packages/render/`, or `pnpm-lock.yaml`).

## What was built

Deepened `@arcward/worldgen`'s M3-D cave & Builders' Undercroft system (`packages/worldgen/src/caves/**`) with strict O'Neill Option B glass-window protection, generator-aware subterranean profiles across all 20+ live generators, and fast wrap-safe entrance discovery:

1. **O'Neill Option B Glass-Window Safety (`profiles.ts`, `entrances.ts`, `sdf.ts`):**
   - Added `optionBCaveWindowPairCount(spec)` and `isOneillOptionBCaveWindow(spec, sNorm, marginFrac = 0.015)` normalizing both even (`6`) and odd (`3`) Option B bands (`3L+3W`).
   - Guarded `evaluateSinkholeCell` and `evaluateStarwellCell` (with `1.5% + (MAX_ENTRANCE_RADIUS_M + 4) / C` margin) so sinkholes, cave mouths, and starwells never puncture recessed `-8 m` glass strips.
   - Guarded `resolveColumnState` (`lastColInGlass`) across ALL 3 SDF entrypoints (`caveSampleInto`, `caveSampleIntoWithWasm`, and `evalCaveColumnDensitiesInto`) so tunnels, caverns, and Builders' Undercroft chambers strictly return `carveM === 0` / uncarved solid density inside glass window strips while keeping open rings & Option A cylinders 100% bit-exact.
2. **Generator-Aware Cave & Undercroft Profiles (`profiles.ts`, `types.ts`, `entrances.ts`, `sdf.ts`):**
   - Added `resolveGeneratorCaveProfile(generatorId)` covering all 20+ built-in generators (plus `sea-stacks-v1`, `limestone-cenotes-v1`, and future-proof neutral fallback):
     - Karst & Cenote (`karst-towers-v1`, `limestone-cenotes-v1`): elevated sinkhole & cavern density.
     - Volcanic & Basalt (`volcanic-caldera-v1`, `basalt-columns-v1`): `'ember-tube'` lava-tube caverns.
     - Glacial & Fjord (`glacial-icecap-v1`, `glacial-lagoons-v1`, `alpine-fjord-v1`): `'ice-hollow'` glacial ice-caves & moulins.
     - Canyon, Badlands & Mesa (`canyon-rift-v1`, `badlands-hoodoos-v1`, `mesa-buttes-v1`): `'slot-cave'` vertically stretched slot canyons.
     - Coastal & Reef (`coral-atoll-v1`, `archipelago-v1`, `sea-stacks-v1`, `braided-delta-v1`): `'sea-cave'` tidal grottoes.
     - O'Neill & Arid (`oneill-banded-v1`, `oneill-habitat-v1`, `fist-of-god-v1`, `desert-dunes-v1`, `salt-flats-v1`): `'undercroft'` architectural vaults.
   - Preserves strictly neutral `1.0` scales (`themeOverride: null`) on `'ring-v1'` so canonical `golden/1-dev/caves.json` fingerprints and WASM parity stay 100% bit-identical.
3. **Pure `@arcward/detmath` Wrap-Safe Entrance Discovery (`entrances.ts`):**
   - Added `queryNearbyCaveEntrances(ring, pos, radiusM, out?)` accepting `RingSpec` (cached via `WeakMap`) or `RingContext`, reusing `out` array & slots in place, computing wrap-safe `distanceM` (`dhypot`), `bearingRad` (`datan2`), and `verticalDeltaM`, sorted ascending by distance (`id` tie-break).

## Verification & Measurements

- `./node_modules/.bin/biome check packages/worldgen/src/caves/`: **PASS (15 files, 0 issues)**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/caves/`: **PASS (4/4 files, 15/15 tests)**
  - `caves-v2.test.ts`: **3/3 PASS** — `cpu.caves.queryNearbyCaveEntrances = 0.0268 ms` raw / `0.0268 ms` normalized (`< 0.05 ms` target)
  - `golden.test.ts`: **1/1 PASS** (100% bit-exact `golden/1-dev/caves.json` across all 5 ring classes)
  - `wasm.test.ts`: **4/4 PASS** (`wasmBatch = 0.352 ms`, `3.02×` speedup, 100% parity)
  - `caves.test.ts`: **7/7 PASS** (`caveSampleInto = 0.799 us/sample`, `18^3 chunk = 1.263 ms`)
- `node tools/check/src/cli.ts`: **PASS (17/17 checks on latest `origin/main`!)**
