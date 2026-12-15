# 2026-12-15 — World Palette Diversity: 5-Star Procedural Spectrum, Groundcover Biosphere Sync & Ring-Coherent Landmarks (#6609)

**Issue:** `#6609` (`Refs #5375`)  
**Branch:** `antigravity/feat-world-palette-diversity`  
**Owner:** `[antigravity render-terrain]`  
**Scope:** `packages/ringspec`, `packages/render/src/groundcover`, `packages/render/src/hero-landmarks`, `apps/web/src/integration` (`0` edits to `packages/core`, `0` extra GPU draw calls, `0.00 ms` per-frame GPU delta).

## What Changed

1. **Full 5-star spectrum & star-coupled sky scatter on procedural v2 rings (`packages/ringspec/src/generate.ts`):**
   - Previously, `FIRST_RING_CLASS = 'small'` combined with default-on `class-atmosphere` overwrote the seed-drawn star class with `rc.atmosphereProfile.starClass` (`'yellow'` on `small`/`great`/`tuned`, `'orange'` on `orbital`, `'white'` on `bishop`), locking `100%` of bare-`/` rings to a yellow star + Earth-blue sky + Earth-green foliage and eliminating `'red'` dwarf and `'binary'` star classes (`0%`).
   - On `terrainVersion === 2` (all bare-`/` fresh rolls, broken-link fallbacks, and `?terrainVersion=2` links), `ringSpecFromSeed` now preserves the seed-drawn star class (`drawnStar`, still honoring explicit `overrides.starClass` and `starInside` luminosity/radius constraints), avoids tinting non-matching stars with another class's `starTint`, blends a star-class-coupled atmospheric scatter base (`72%`) with `profile.tintRGB` (`28%`), and applies wider per-seed sky chromatic jitter (`±0.32`) while keeping `specProblems(spec) === []` and exact `ringKey` round-trip determinism.
   - Legacy `v1` (`terrainVersion` omitted or `1`) stays **100% bit-for-bit unchanged** so `/w/` shared worlds, M1 golden fingerprints (`golden/ringspec.json`), curated v1 `presets`, and `ref-*` metal-3 visual baselines remain unaffected.
2. **Groundcover biosphere harmonization (`packages/render/src/groundcover/biosphere-palette.ts`, `packages/render/src/groundcover/pass.ts`, `apps/web/src/integration/ring-biosphere.ts`):**
   - Added pure Layer-6 `applyBiospherePaletteToSpecies` / `resolveBiosphereGroundCoverSpecies` and `GroundCoverPass.setBiospherePalette(grammars, mutation, provinceStyleId)` wired from `createRingBiosphereSync`.
   - On procedural rings, near-field grass, ferns, sedges, and wildflowers re-pack their static species uniform block once on ring/biosphere sync to match the ring's `FloraGrammar` leaf/bark/bloom pigments and `RingProvinceMutation.paletteOffsetDelta` (`0` WGSL changes, `0` per-frame heap allocations, `0.00 ms` per-frame GPU delta).
   - Canonical `amber-hollow` resets to `null` (zero-allocation canonical passthrough), preserving all `ref-*` baselines.
3. **Ring-coherent Builder architectural stone & beacon cultures (`packages/render/src/hero-landmarks/placement.ts`):**
   - Replaced per-cell cycling over the same 4 stone palettes with a deterministic per-ring Builder architectural signature derived once from `ring.seed` (`75%` primary stone culture + `25%` weathered secondary stone across 6 grounded PBR palettes, paired with a ring-wide beacon hue across 6 cultures with subtle per-archetype harmonic shifts).
   - All landmark cell hashes, world coordinates, IDs, archetypes, orientations, and scales stay 100% unchanged; CPU packing remains zero-allocation (`0.081 ms`, `0.056` normalized).

## Empirical 5-Ring Bare-`/` Diversity Measurement (`{ ringClass: 'small' }, { classAtmosphere: true, terrainVersion: 2 }`)

| Ring | Before (`origin/main@50746f1ac`) | After (`antigravity/feat-world-palette-diversity`) |
| --- | --- | --- |
| `amber-reach` | `yellow` `[1, 0.86, 0.77]`, sky `[0.13, 0.54, 1]`, Earth-green canopy `[0.23, 0.54, 0.10]`, static green grass, mixed 4-stone ruins | `binary` `[1, 0.90, 0.88]`, teal-cyan sky `[0.18, 0.63, 1]`, sea-jade trees `[0.27, 0.54, 0.44]`, harmonized teal-sage grass `[0.26, 0.56, 0.54]` + coral blooms `[0.76, 0.28, 0.40]`, redstone/limestone culture + gold beacons |
| `velvet-spire` | `yellow` `[1, 0.86, 0.77]`, sky `[0.14, 0.43, 1]`, olive canopy `[0.43, 0.40, 0.03]`, static green grass | `yellow` `[1, 0.86, 0.77]`, deep cobalt sky `[0.15, 0.33, 1]`, olive-amber trees `[0.31, 0.35, 0.17]`, warm moss grass `[0.18, 0.51, 0.34]` + gold-cream blooms `[0.52, 0.52, 0.42]`, redstone/sandstone culture + cyan beacons |
| `cinder-basin` | `yellow` `[1, 0.86, 0.77]`, sky `[0.13, 0.48, 1]`, Earth-green canopy `[0.15, 0.49, 0.10]`, static green grass | `red` `[1, 0.52, 0.20]`, rose-violet sky `[0.33, 0.37, 1]`, aubergine-plum trees `[0.17, 0.04, 0.19]`, crimson-plum grass `[0.29, 0.05, 0.17]` + rust blooms `[0.45, 0.16, 0.14]`, basalt/alabaster culture + cyan beacons |
| `frost-arch` | `yellow` `[1, 0.86, 0.77]`, sky `[0.13, 0.50, 1]`, Earth-green canopy `[0.18, 0.49, 0.13]`, static green grass | `white` `[0.83, 0.84, 1]`, electric sapphire sky `[0.10, 0.33, 1]`, emerald-teal trees `[0.22, 0.61, 0.49]`, teal-jade grass `[0.22, 0.64, 0.38]` + lavender blooms `[0.65, 0.57, 0.87]`, basalt/alabaster culture + rose-violet beacons |
| `lapis-reef` | `yellow` `[1, 0.86, 0.77]`, sky `[0.14, 0.46, 1]`, Earth-green canopy `[0.20, 0.55, 0.02]`, static green grass | `red` `[1, 0.52, 0.20]`, rose-indigo sky `[0.39, 0.33, 1]`, obsidian-mulberry trees `[0.14, 0.11, 0.12]`, russet undergrowth `[0.16, 0.28, 0.05]` + magenta-orchid blooms `[0.76, 0.32, 0.77]`, granite/sandstone culture + cyan beacons |

- **100 bare-`/` rings star-class distribution:**
  - Before: `yellow: 100, orange: 0, red: 0, binary: 0, white: 0`
  - After: `yellow: 29, orange: 30, red: 17, binary: 13, white: 11`

## Verification

- **Stage 1 (`0` Chromium, `origin/main@02d55de5c`):**
  - `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` -> **`pnpm check passed on 4331ab594 in 54 s`** (`24/24` repo checks `7.2 s`, `26/26` affected typecheck/lint/Node tests/build `46.4 s` incl. `@arcward/ringspec` `6/6` / `44/44` + live Cloudflare `workerd`, `@arcward/render` lint `1353` clean / `test:node` + new `biosphere-palette.test.ts` `4/4` + `hero-landmarks/pass.test.ts` `9/9` CPU pack `0.0823 ms`, `@arcward/worldgen` `179/179` / `1008/1008`, `@arcward/web` `471/471` / `2845/2845` + `vite build`, `bundle-budget: passed`).
- **Follow-up filed:** Unassigned `#6612` (`found,bug,size-S`) for `apps/web/src/skeleton/spa-ring-nav.ts:155` omitting `terrainVersion: 2` when forwarding SPA "New world" hops into `buildRing`.
- **Stage 2 (with `[chromium-slot]`):** pending full `pnpm check --strict` + `@arcward/tool-bench test:browser` (`17/17` metal-3 visual refs).
