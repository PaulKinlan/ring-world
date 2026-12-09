# 2026-12-09 — `#2219` Pluggable World Generators: `archipelago-v1` & `canyon-rift-v1`

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-worldgen-archipelago-canyon`
- **Issue:** Refs `#2219` (`#3171` & `#3244` item 2)

## Summary
Implemented and registered two distinct, pure-deterministic pluggable `WorldGenerator` profiles in `packages/worldgen/src/generators/` (completing all 5 built-in generators selectable in World Lab v2 — zero `packages/core` edits needed since `WorldGeneratorId` is open!):

1. **`packages/worldgen/src/generators/archipelago-v1.ts` (`archipelagoV1Generator`, supports `'rim'` & `'caps'`):**
   - Pure `@arcward/detmath` + `@arcward/noise` + `@arcward/rng` (zero banned `Math.*`, zero `import.meta.glob`, identical across Node, browsers, and `workerd`).
   - Deep-cobalt global ocean (`~75–82%` water) punctuated by periodic 3×3 site-grid crescent coral atolls with breached shallow turquoise lagoon shelves (`-1.5..-12 m`, pairing with high-altitude flying bathymetry) and terraced volcanic caldera spires (`+140..+480 m`) with concave summit craters, white-sand spits, and abyssal basins (`-35..-80 m`).
   - Hoisted zero-allocation octave bundles in `generateTile` and `groundFor`, seam-free modulo `C` wrap (`2 * ctx.localPeriodS` periodic atoll cells).
2. **`packages/worldgen/src/generators/canyon-rift-v1.ts` (`canyonRiftV1Generator`, supports `'rim'` & `'caps'`):**
   - Pure `@arcward/detmath` + `@arcward/noise`, seam-free modulo `C` wrap.
   - High arid sandstone mesa plateaus (`+140..+320 m`) carved by sinuous braided primary & tributary chasm rivers (`|fbm2|` zero-contour folds dropping to `-9..+2 m` water channels with riparian emerald strips), monotone smooth-staircase geological terrace benches (`28 m` strata), sandy alluvial talus aprons, and rim/end-cap escarpments.
3. **`registry.ts`, `public.ts`, & `archipelago-canyon.test.ts`:**
   - Registered both in `packages/worldgen/src/generators/registry.ts` and exported from `public.ts` (all 5 built-ins live: `ring-v1`, `oneill-habitat-v1`, `oneill-banded-v1`, `archipelago-v1`, `canyon-rift-v1`).
   - Verified ocean fraction, shallow shelves, deep basins, volcanic peaks, mesa plateaus, chasm rivers, bit-exact determinism, exact `tileLast col 65 === tileZero col 1` seam wrap, overview full vs row-sliced parity, capsule sweep, and Rule-9 L0 tile timing (`< 200 ms` CI 10× cap, real pure-TS budget `20 ms`).

## Verification & Measurements
- `node tools/check/src/cli.ts`: **PASS** (`14/14` incl. `determinism`, `layers`, `exports`, `perf-now`).
- `biome check`: **PASS** (`0` issues).
- `tsc -p packages/worldgen/tsconfig.json --noEmit`: **PASS** (`0` errors).
- `@arcward/worldgen` Node Vitest (`src/generators/`, `src/index.test.ts`, `src/terrain/golden.test.ts`, `src/overview/golden.test.ts`): **PASS**.
- `archipelago-v1` L0 tile (`measureBudget`, Node): **`17.35 ms`** normalised (`real budget 20 ms`).
- `canyon-rift-v1` L0 tile (`measureBudget`, Node): **`16.12 ms`** normalised (`real budget 20 ms`).
