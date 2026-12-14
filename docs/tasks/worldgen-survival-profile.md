---
id: worldgen-survival-profile
title: "Generated survival profile per ring and danger rating per sector"
milestone: M5
wave: 47
package: packages/worldgen
owns:
  - docs/tasks/worldgen-survival-profile.md
  - packages/worldgen/src/survival-profile/**
  - packages/worldgen/src/index.ts  # additive re-export only
depends_on: []
critical_path: false
size: M
design: [27-survival.md, 75-survival-mode.md, 23-weather-atmosphere-water.md, 02-star-and-day-night.md, 55-repairs-you-can-see-from-anywhere.md]
---

## Goal

Generate each ring's survival profile from its spec (condition, class, light scheme, climate), as design 75 section 5 says, and a danger rating for any sector that the survey can show at a distance. Pure, deterministic, no hand placement. This is what makes the ring the difficulty setting (decision `2026-12-13-survival-mode-design`, SM1).

## Consumes

- `RingSpec`, `Condition` from `@arcward/core`
- `ringClimate`, `climateAt` from `packages/worldgen/src/climate/`
- Ring faults from `packages/worldgen/src/faults/` (stalled plates, breaches)

## Produces

- `interface SurvivalProfile { waterRate: number; foodRate: number; coldNightDropC: number; heatBiasC: number; airlessSectorShare: number; salvageRichness: number; lifeRichness: number }` (multipliers around 1 for Expedition on a temperate weathered ring)
- `survivalProfileOf(spec: RingSpec): SurvivalProfile`
- `type DangerRating = 0 | 1 | 2 | 3` (calm, care, hard, deadly) and `sectorDangerAt(spec: RingSpec, s: number, u: number, out: SectorDanger): SectorDanger` with the main cause (`'dry' | 'cold' | 'thin-air' | 'breach' | 'dark' | 'none'`)

## Steps

1. Tests first: profiles for the five golden rings; pristine gentler than wrecked on every rate; the first ring (failing) has salvage richness above 1.
2. Map condition to base multipliers (table in 75, section 5); add class and light-scheme terms (long great-ring nights, frequent small-ring nights); add climate (rain below the DRY threshold raises water rate).
3. Sector danger from climate, altitude, faults and air at that sector; allocation-free with an `out` object.
4. Golden file `golden/1-dev/survival-profile.json`.

## Definition of done

- `pnpm check` passes; deterministic across runs and workers.
- `sectorDangerAt` under 2 µs per call (bench), no allocations.
- Log with the profile of each golden ring.
- Switched on behind `?flags=survival` where it has a visible effect; log in `docs/log/`.

## Out of scope

- Applying the profile to needs: `sim-survival-pacing`.
- Showing the rating: `web-survival-start` and the survey.
