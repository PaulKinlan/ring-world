# 2026-12-10 — M3/M5 Weather: O'Neill Option B (`3L+3W`) Glass-Bay Honesty & 24+ Generator Meteorological Profiles

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-m3-worldgen-weather-optionb-profiles`
- **Scope:** `packages/worldgen/src/weather/{profiles.ts,profiles.test.ts,field.ts,index.ts,public.ts}` + `docs/log/2026-12-10-feat-m3-worldgen-weather-optionb-profiles.md` (zero edits to `packages/core`, `packages/worldgen/src/index.ts`, `generators/`, `climate/`, `caves/`, or `pnpm-lock.yaml`).

## Summary
Upgraded `@arcward/worldgen` weather fields (`packages/worldgen/src/weather/`) with multi-tile O'Neill Option B (`3L+3W`) glass-bay skylight honesty and tailored meteorological profiles across all **24+** built-in pluggable world generators (proactively including `bioluminescent-fjords-v1` & `redwood-calderas-v1`) while keeping canonical open `'ring-v1'` **100% bit-exact**:
- **New `packages/worldgen/src/weather/profiles.ts`:**
  - Exported `ONEILL_WEATHER_WINDOW_MARGIN_FRAC = 0.015`, `ONEILL_WEATHER_WINDOW_CLOUD_DAMP = 0.25`, `oneillWeatherBandPairCount(spec)` (normalizing even `6`, odd `3`, defaulted `oneill-banded-v1` -> `3` pairs; `0` on open rings & Option A), `isOneillOptionBWeatherWindow`, and multi-tile `isWeatherPosInOneillWindow(spec, pos, marginFrac)` using `pos.ts0 * TILE_BASE_M + pos.s` + `floorMod`.
  - Exported `GeneratorWeatherProfile`, `resolveGeneratorWeatherProfile(generatorId?)`, and `resolveWeatherProfileForSpec(spec)` covering all built-in generators (lush misty `cloud-forest-v1`/`mangrove-deltas-v1`/`redwood-calderas-v1`, crisp hyper-arid `desert-dunes-v1`/`salt-flats-v1`, windswept `obsidian-steppes-v1`/`glacial-icecap-v1`, calm engineered `oneill-banded-v1`/`oneill-habitat-v1`) with strictly neutral `'ring-v1'` and future-slug fallback.
- **Updated `packages/worldgen/src/weather/field.ts`, `index.ts`, `public.ts`:**
  - Canonical open `'ring-v1'` bypasses post-shaping completely (`0`-bit diff on `golden/1-dev/weather.json`, `weather.test.ts`, and both WASM parity suites).
  - Non-default generators & Option B cylinders apply zero-alloc post-shaping identically after both WASM (`tryEvalWeatherPointWasm`/`tryEvalWeatherBandWasm`) and pure-TS paths: Option B glass window strips clear precipitation (`precipKind = 'none'`, `precipRate = 0`), damp cloud cover (`* 0.25`), and maintain crisp visibility (`>= 60 km`) in both `weatherInto` and `sampleWeatherBand` while strictly preserving vacuum/space honesty above `thinAirHeightM`.
- **Added `packages/worldgen/src/weather/profiles.test.ts`:** verifies Option B band normalization & multi-tile wrapping, Option B skylight glass clarity in `weatherAt` & `sampleWeatherBand`, `>= 24` live generator profiles + biome wind/cloud/visibility ordering, exact TS vs WASM parity for both `weatherInto` & `sampleWeatherBand`, and Rule-9 `@arcward/perfkit` `measureBudget`.

## Checks & Measurements
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `biome check packages/worldgen/src/weather/`: **18 files, 0 issues**
- `tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**
- `@arcward/worldgen` Node Vitest (`src/weather/`): **5/5 files, 21/21 PASS**
  - `golden.test.ts`: **1/1 PASS** (100% bit-exact)
  - `weather.test.ts`: **9/9 PASS** (`weatherInto = 309 ns/sample`, `sampleWeatherBand(1024x32) = 0.39 ms`)
  - `wasm/wasm.test.ts`: **3/3 PASS** (`5.22x` speedup)
  - `wasm/point-wasm.test.ts`: **4/4 PASS** (`3.97x` speedup)
  - `profiles.test.ts`: **4/4 PASS** (Option B `weatherInto(2048) = 1.22 ms`, `factor = 1.00`, Rule-9 cap `60 ms`)
