# Log: M3 Overview 26-Generator Curated Profiles, Option B Dry Glass-Bay Inland Water & WASM Alias Hardening

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-worldgen-overview-26gen`

## Summary
Completed `26/26` curated sky-arch overview parity and fixed two real defects inside `packages/worldgen/src/overview/**`:

1. **`26/26` curated overview profiles & Option B texel helpers** (`overview/profiles.ts`, `overview/public.ts`):
   - Added pure-leaf `GENERATOR_OVERVIEW_PROFILES` (`26/26` built-ins incl. `bioluminescent-fjords-v1` and `redwood-calderas-v1`, prototype-key safe via `Object.hasOwn`, deterministic neutral `27+` fallback, `resolveOverviewProfileForSpec` mirroring `resolveNonDefaultGenerator`).
   - Added `resolveOverviewOptionBBandPairs`, `isOverviewPhaseInOptionBWindow`, and `isOverviewTexelInOptionBWindow` (matching `overviewTexelCoords` `(x + 0.5) / width` bit-for-bit).
2. **O'Neill Option B `3L+3W` dry glass-bay inland-water protection** (`overview/inland-water.ts`):
   - Stored `optionBBandPairs` on `OverviewInlandWater` from `createOverviewInlandWater` / `createOverviewInlandWaterForSpec` (`0` for open rings & Option A, keeping the WASM path 100% untouched & bit-exact).
   - `applyInlandWater` skips Option B transparent window columns (`phase >= 0.5`) so phantom inland rivers/lakes never paint blue water onto glass window strips on the overhead sky arch.
3. **Overview WASM `ringKey` aliasing guard** (`overview/wasm/runtime.ts`):
   - Tracked `lastCtxRef` alongside `lastRingKey` in `OverviewKernelRuntime` so two distinct `RingContext` instances aliasing the same `ringKey` never reuse stale linear-memory tables.

## Verification
- `./node_modules/.bin/biome check packages/worldgen/src/overview/`: **0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run packages/worldgen/src/overview/profiles.test.ts packages/worldgen/src/overview/overview.test.ts packages/worldgen/src/overview/inland-water.test.ts packages/worldgen/src/overview/wasm.test.ts packages/worldgen/src/overview/golden.test.ts`: **5/5 files, ALL PASS**
