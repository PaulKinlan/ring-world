---
id: worldgen-hero-landmark-sites
title: "Pure worldgen query for deterministic hero landmark monoliths, portals, and spires"
milestone: M3
wave: 31
package: packages/worldgen
owns:
  - packages/worldgen/src/landmarks/**
  - packages/worldgen/src/index.ts
depends_on: [worldgen-terrain]
critical_path: true
size: S
design: [03-procedural-generation.md, 28-lore-and-discovery.md, 36-oneill-cylinders.md]
---

## Goal

Expose a fast, deterministic, O(1)-per-cell query (`heroLandmarksNear` and `nearestHeroLandmark`) in `@arcward/worldgen` matching the placement lattice, wrap semantics, Option B skylight exclusion, and archetype assignment of `HeroLandmarksPass` (`HERO_LANDMARK_CELL_M = 768`, `spawnU < 0.24`), so arrival (`apps/web/src/integration/start-view-search.ts`), `first-light`, `lore-decoder`, and `echo-stones` can locate nearby Builder monoliths, portal arches, and trailhead spires without importing `@arcward/render` or duplicating placement hashes.

## Consumes

- `RingContext`, `heightAt`, `waterAt` (`packages/worldgen/src/terrain/`)
- `deriveSeed`, `hash2`, `toUnit` / integer hashing matching `packages/render/src/hero-landmarks/placement.ts` (`HERO_LANDMARK_CELL_M = 768`, `HERO_LANDMARK_ARCHETYPE_COUNT = 3`, Option B window seam exclusion)
- `floorMod`, `deltaPosS`, `fromAbsS`, `RingPos`, `TILE_BASE_M` (`@arcward/core`)

## Produces

- `packages/worldgen/src/landmarks/index.ts` and `public.ts` re-exported from `packages/worldgen/src/index.ts`:
  - `HERO_LANDMARK_SITE_CELL_M = 768`
  - `HeroLandmarkKind = 'monolith' | 'portal' | 'spire'`
  - `HeroLandmarkSite` (`id`, `kind`, `archetype`, `pos: RingPos`, `scale`, `yawRad`, `distanceM`)
  - `heroLandmarksNear(ctx: RingContext, pos: RingPos, radiusM?: number, maxResults?: number): HeroLandmarkSite[]`
  - `nearestHeroLandmark(ctx: RingContext, pos: RingPos, maxRadiusM?: number): HeroLandmarkSite | null`

## Steps

1. Write unit tests first in `packages/worldgen/src/landmarks/landmarks.test.ts` covering: determinism by `RingSpec.seed`, exact coordinate/archetype parity with `HeroLandmarksPass` (`packages/render/src/hero-landmarks/placement.ts` formulas), `s = 0 / C` seam wrap on `small`, `bishop`, and `great` rings, O'Neill Option B skylight strip exclusion (`ends: 'caps'`, `bands: 6` & omitted `bands` on `oneill-banded-v1`), rejection of submerged sites (`waterDepthM > 0`), and extreme-coordinate safety (`ts0 = 1e305`, `NaN`).
2. Implement `packages/worldgen/src/landmarks/` using pure `@arcward/detmath` + `@arcward/rng` + integer math (zero banned `Math.*` calls per repo `determinism` check).
3. Ground candidate positions via `heightAt` / water depth check and exclude underwater or Option B skylight cells.
4. Export via `packages/worldgen/src/index.ts` and verify `@arcward/perfkit` `measureBudget` stays `< 0.5 ms` for a `2,400 m` query radius.

## Definition of done

- `heroLandmarksNear` and `nearestHeroLandmark` exported from `@arcward/worldgen` (`packages/worldgen/src/index.ts`).
- Repo `determinism` & `layers` checks pass (`0` banned `Math.*`, `0` upward imports).
- `landmarks.test.ts` passes all wrap, Option B, dry-ground, and `< 0.5 ms` budget assertions (`10x` test threshold with `measureBudget` printed).
- Pure library change: record parity/perf numbers in `docs/log/`.

## Out of scope

- Replacing `packages/render/src/hero-landmarks/placement.ts` inside `@arcward/render` (`@arcward/render` is Layer 6 and cannot import `@arcward/worldgen`); coordinate-parity check lives in `apps/web` arrival integration tests.
- Modifying `openStartForRing` (`web-arrival-monolith-sightline`).
