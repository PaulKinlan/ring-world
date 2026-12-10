# 2026-12-10 — Expand Built-In Pluggable World Generators (`24 -> 26`): `bioluminescent-fjords-v1` & `redwood-calderas-v1`

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-worldgen-fjords-redwood-26`
- **Scope:** `packages/worldgen/src/generators/{bioluminescent-fjords-v1.ts,redwood-calderas-v1.ts,fjords-redwood.test.ts,registry.ts,public.ts}` + `docs/log/2026-12-10-feat-worldgen-fjords-redwood-26.md` (zero edits to `packages/core`, `packages/worldgen/src/index.ts`, `climate/`, `caves/`, `apps/`, or `pnpm-lock.yaml`).

## Summary
Expanded `@arcward/worldgen`'s live built-in pluggable world generator registry from **24 -> 26** with two visually unforgettable, biome-distinct M3/M6 worlds built purely on `@arcward/detmath` + `@arcward/noise` (zero `Math.sin/cos/exp/pow`) with exact `s = 0 / C` C0 wrap continuity and native O'Neill Option B `3L+3W` (even `6` & odd `3`) glazing-deck / land-strip compatibility:
1. **`bioluminescent-fjords-v1` (`Bioluminescent Fjords`):** steep-walled coastal fjords with deep luminous tidal channels (`-8..-22 m`), branching coastal side-arms, terraced hanging-valley waterfall benches, sculpted sea-arch headlands, snow-dusted high cirques, and native Option B `3L+3W` recessed `-8 m` `foundation` glazing decks (`water = false`).
2. **`redwood-calderas-v1` (`Redwood Mist Calderas`):** monumental ancient ringed caldera basins with sheltering mist-basin floors, stepped crater-rim amphitheaters, radial erosion gullies, warm thermal-spring lakes (`-6..-16 m`), and native Option B `3L+3W` compatibility.
3. Registered & exported both in `packages/worldgen/src/generators/{registry.ts,public.ts}` (zero edits to `packages/worldgen/src/index.ts`).

## Checks & Measurements
- `node tools/check/src/cli.ts`: **17/17 PASS** (incl. `exports`, `determinism`, `perf-now`, `pr-quality-guards`)
- `biome check` (`5` touched files): **0 issues**
- `tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**
- `@arcward/worldgen` Node Vitest (`fjords-redwood.test.ts`, `nonpot-coarse-lod.test.ts`, `dispatch.test.ts`, `fauna/generator-grounding.test.ts`, `life/placement/generator-grounding.test.ts`, `features/profiles.test.ts`, `transit/option-b.test.ts`, `lore/option-b.test.ts`, `caves/caves-v2.test.ts`): **9/9 files, 53/53 PASS (`2.13 s`)**
  - `bioluminescent-fjords-v1`: `heightAt = 1.655 us/call` (real budget `2.0 us`), `L0 tile = 6.00 ms` (real budget `20 ms`, `factor = 1.00`)
  - `redwood-calderas-v1`: `heightAt = 1.526 us/call` (real budget `2.0 us`), `L0 tile = 5.96 ms` (real budget `20 ms`, `factor = 1.00`)
- Cross-package verification with `26` generators:
  - `@arcward/web` (`world-lab/boot.test.ts`, `photo-studio/photo-studio.test.ts`, `fast-travel/fast-travel.test.ts`): **3/3 files, 20/20 PASS**
  - `@arcward/ui` (`panels/world-lab/panel.test.ts`): **1/1 file, 4/4 PASS**
