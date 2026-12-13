---
id: worldgen-world-experience-deck
title: "Deterministic WorldExperienceDeck rolling 3-5 rare regional Signature World Experiences spaced 2-12 km apart"
milestone: M4
wave: 40
package: packages/worldgen
owns:
  - packages/worldgen/src/features/experiences/**
  - packages/worldgen/src/features/index.ts
  - packages/worldgen/src/features/public.ts
depends_on: [worldgen-notable-features, worldgen-lore, worldgen-tree-of-life]
critical_path: false
size: M
design: [72-spore-procedural-uniqueness-and-world-experiences.md, 20-core-loop.md, 28-lore-and-discovery.md, 12-living-world.md]
---

## Goal

Create a deterministic `WorldExperienceDeck` generator under `packages/worldgen/src/features/experiences/` that rolls `3–5` rare regional Signature World Experiences per ring window spaced `2,000–12,000 m` apart across distinct provinces — Resonant Builder Monolith Sanctuaries, Dusk Bioluminescent Bloom Valleys, Tidal Mirror Salt Basins & Sunken Conduits, Geothermal Updraft Spires, and Seasonal Herd Migration Corridors — grounded to terrain, coherent with `RingHistory` and `TreeOfLife`, and ready for Pillar 4B's diegetic horizon-pull cues and Field Guide discovery entries (`#5678`), tracked in `#5674` (decision `docs/decisions/2026-12-13-wave-40-procedural-uniqueness-and-living-diversity.md`).

## Consumes

- `packages/worldgen/src/context/ring-context.ts` (`RingContext`, `provinceBlendAt`, `SEA_LEVEL_M`)
- `packages/worldgen/src/terrain/layers.ts` (`evalBaseHeightNormalised`) and `packages/worldgen/src/features/{probe.ts,profiles.ts}` (`isFeaturePosInOneillOptionBWindow`, standable grounding helpers)
- `packages/worldgen/src/lore/` (`generateRingHistory`, `generateSiteInscription`, `BuilderStyleFamily`, `LoreConceptId`)
- `packages/worldgen/src/life/tree-of-life/` (`generateTreeOfLife`, `Biosphere`, `DuskResponse`)
- `@arcward/detmath` & `@arcward/rng` (strictly zero `Math.sin/cos/pow/atan2` or `Math.random`)
- `docs/design/72-spore-procedural-uniqueness-and-world-experiences.md` (§6.1 exact 5 archetypes, spacing, and cue metadata)

## Produces

- `packages/worldgen/src/features/experiences/types.ts` (`<= 600` LOC):
  - `WORLD_EXPERIENCE_KINDS = ['monolith-sanctuary', 'biolum-bloom-valley', 'tidal-mirror-basin', 'geothermal-updraft-spire', 'migration-corridor'] as const`.
  - `WorldExperienceKind`, `HorizonCueKind = 'light-shaft' | 'dusk-glow' | 'mirror-glint' | 'thermal-flock' | 'migration-ribbon'`, `ExperiencePeakWindow = 'any' | 'dusk-night' | 'golden-hour' | 'midday'`.
  - `WorldExperienceSite`: `id`, `kind`, `ringKey`, `pos: RingPos`, `provinceStyleId`, `nameSeed`, `radiusM`, `cueRangeM` (`2_500..14_000 m`), `cueKind`, `peakWindow`, `discoveryRadiusM` (`120..350 m`), `updraftMps` (non-zero `6..14` for `geothermal-updraft-spire`), `corridorWaypoints` (optional `readonly RingPos[]` spanning `3–8 km` for `migration-corridor`), `inscriptionConcepts` (optional 3 `LoreConceptId`s for `monolith-sanctuary`), `builderStyleFamily`, and `cueRgb: Rgb`.
  - `WorldExperienceDeck`: `ringKey`, `anchorPos`, `sites: readonly WorldExperienceSite[]` (`3 <= sites.length <= 5`, sorted deterministically).
- `packages/worldgen/src/features/experiences/corridors.ts` (`<= 600` LOC):
  - Pure terrain-grounded spline builder for `migration-corridor` (`3–8 km` cross-province paths linking two distinct biomes while avoiding deep sea and O'Neill Option B glass strips) and habitat suitability scorers for all 5 experience kinds.
- `packages/worldgen/src/features/experiences/deck.ts` (`<= 600` LOC):
  - `generateWorldExperienceDeck(ctx: RingContext, anchorPos?: RingPos, opts?: ExperienceDeckOptions): WorldExperienceDeck`:
    - Deterministic sector/region-anchored candidate search rolling `3–5` distinct `WorldExperienceSite`s within `2,000–12,000 m` of `anchorPos` (and guaranteeing pairwise spacing `>= 2,000 m` across sites, preferring distinct `provinceStyleId`s).
    - Guarantees every site is safely grounded on standable terrain (or shallow shelf for `tidal-mirror-basin`), strictly outside O'Neill Option B glass window strips (`isFeaturePosInOneillOptionBWindow`), and skips ecological experiences cleanly on airless/wrecked rings while retaining Builder/geothermal sites.
    - WeakMap per-`RingContext` LRU cache (`<= 0.1 ms` warm query, `<= 2.0 ms` cold roll).
- `packages/worldgen/src/features/{index.ts,public.ts}`:
  - Re-exports `generateWorldExperienceDeck`, `WORLD_EXPERIENCE_KINDS`, and all experience types (already re-exported via `packages/worldgen/src/index.ts`; zero edits to `sector.ts` [frozen `876/876` LOC], `probe.ts` [frozen `1101/1101` LOC], `packages/worldgen/src/index.ts`, or `packages/core/**`).

## Steps

1. Write unit & golden tests first in `packages/worldgen/src/features/experiences/deck.test.ts` and `golden.test.ts` verifying:
   - Exact site count `3 <= sites.length <= 5` across 5 ring classes (including small, orbital, bishop, tuned, and closed O'Neill Option B cylinders).
   - Pairwise distance invariant `>= 2,000 m` between every pair of sites in a deck, and regional distance from anchor within `[2,000 m, 12,000 m]`.
   - Zero sites placed on O'Neill Option B glass window strips; `tidal-mirror-basin` grounded at shallow/flat margins; `geothermal-updraft-spire` carries `6 <= updraftMps <= 14`; `migration-corridor` carries valid `3–8 km` grounded waypoints; `monolith-sanctuary` carries 3 valid `LoreConceptId`s matching `RingHistory`.
   - Bit-exact determinism across repeated runs and zero change to existing `sectorFeatures()` golden hashes.
   - Performance budget: `<= 2.0 ms` cold regional deck roll and `<= 0.1 ms` cached query (`10x` test guard per Rule 9, printing measured time).
2. Implement `types.ts`, `corridors.ts`, and `deck.ts` (each `<= 600` LOC, pure `@arcward/detmath` + `@arcward/rng`, zero external IP terms).
3. Export cleanly via `packages/worldgen/src/features/{index.ts,public.ts}` without touching `sector.ts` or `probe.ts`.
4. Run `pnpm --filter @arcward/worldgen test:node` and `TURBO_FORCE=true pnpm check --strict`.
5. Record measured timings and golden hashes in `docs/log/YYYY-MM-DD-worldgen-world-experience-deck.md`.

## Definition of done

- `generateWorldExperienceDeck()` deterministically produces `3–5` grounded, province-diverse Signature World Experiences spaced `2–12 km` apart with coherent Builder lore, biosphere, and horizon-cue metadata.
- Cold deck roll completes in `<= 2.0 ms`, cached query in `<= 0.1 ms`, existing `sectorFeatures()` outputs remain bit-exact, and O'Neill Option B glass strips are never violated.
- Every new non-test file `<= 600` LOC, `sector.ts` (`876`) and `probe.ts` (`1101`) untouched, zero edits to `packages/core/**` or `packages/worldgen/src/index.ts`, zero IP-hygiene violations, and `pnpm check --strict` green.

## Out of scope

- WebGPU rendering of diegetic horizon cues (`#5678`).
- Discovery persistence, audio resonance bridge, or Field Guide UI entries (`#5678`).
- Changes to `sectorFeatures()` or `packages/worldgen/src/lore/`.
