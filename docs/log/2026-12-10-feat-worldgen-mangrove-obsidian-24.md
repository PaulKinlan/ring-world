# 2026-12-10 — Pluggable World Generators: `mangrove-deltas-v1` & `obsidian-steppes-v1` (`22 -> 24`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-worldgen-mangrove-obsidian-24`
- **Scope:** Strictly `packages/worldgen/src/generators/{mangrove-deltas-v1.ts,obsidian-steppes-v1.ts,mangrove-obsidian.test.ts,registry.ts,public.ts}` + this log file (zero edits to `packages/core`, `apps/`, or `pnpm-lock.yaml`).

## What changed
1. **`packages/worldgen/src/generators/mangrove-deltas-v1.ts` ("Tidal Mangrove Deltas"):**
   - Braided estuarine river-delta islands, shallow anastomosing tidal channels, warm pale silty sandbars, lush emerald mangrove hummocks, coastal backwater lagoons, and weathered rimland bluffs.
   - Pure `@arcward/detmath` + `@arcward/noise` (zero `Math.sin/cos/exp/pow`), strictly even integer periodicities for exact `s = 0 / C` `C0` wrap continuity, non-PoT cylinder coarse-LOD `wrappedTs` safety, reusable module-level column scratch buffers.
2. **`packages/worldgen/src/generators/obsidian-steppes-v1.ts` ("Obsidian Basalt Steppes"):**
   - Dramatic 3-tier stepped columnar basalt plateaus (`basaltStepTerrace`), fractured obsidian scarp ridges, windswept high steppe mesas, black-sand fault shores, and deep cold tectonic rift lakes sculpted to shine from high-altitude flight (`200 m -> 5 km`).
   - Pure `@arcward/detmath` + `@arcward/noise`, strictly even integer periodicities, non-PoT cylinder coarse-LOD `wrappedTs` safety, reusable column scratch buffers.
3. **`packages/worldgen/src/generators/{registry.ts,public.ts,mangrove-obsidian.test.ts}`:**
   - Registered and exported both generators (`22 -> 24` built-in generators) and pinned diversity, exact `s = 0 / C` wrap + open-ring & O'Neill cylinder `C0 < 0.25 m` continuity, tile seam parity, CDLOD L3/L0 slope limits, capsule sweep, and Rule-9 `measureBudget` (`heightAt` & `L0 tile`).

## Verification
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `layers`, `imports`, `determinism`, `exports`, `pr-quality-guards`)
- `./node_modules/.bin/biome check packages/worldgen/src/generators/`: **PASS (59 files, 0 issues)**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node`: **93/93 passed (1 skipped), 515/515 tests PASS (`23.90 s`)**
  - `mangrove-deltas-v1`: `heightAt = 1.363 us/call` (`< 2.0 us` real), `L0 tile = 5.26 ms` (`< 20 ms` real), `factor = 1.00`, exact `s = 0 / C` wrap, CDLOD L3 `< 2.0` / L0 `< 2.2`
  - `obsidian-steppes-v1`: `heightAt = 1.553 us/call` (`< 2.0 us` real), `L0 tile = 5.39 ms` (`< 20 ms` real), `factor = 1.00`, exact `s = 0 / C` wrap, CDLOD L3 `< 2.0` / L0 `< 2.2`
  - `nonpot-coarse-lod.test.ts`: **25/25 PASS** across all 24 built-in generators (including non-PoT cylinder `L7 ts = 2` `wrappedTs` seam check)
  - `fauna/generator-grounding.test.ts` & `life/placement/generator-grounding.test.ts`: **PASS** across all 24 built-in generators
