---
id: worldgen-overview-plants
title: "Plant cover overlay for the whole-ring overview map and arch"
milestone: M3
wave: 11
package: packages/worldgen
owns:
  - packages/worldgen/src/overview/plants/**
  - packages/worldgen/src/index.ts   # additive export lines only
depends_on:
  - core-contracts
  - detmath
  - content-plant-species
  - worldgen-terrain
  - worldgen-overview
  - worldgen-tree-of-life
  - worldgen-ecology-grid
critical_path: false
size: S
design:
  - 03-procedural-generation.md
  - 04-rendering.md
  - 05-architecture.md
  - 08-performance-and-observability.md
  - 09-parallel-development.md
  - 12-living-world.md
---

## Goal

Close the known M1/M1.5 overview gap called out in plan sections 7 and 18 — where forest
colour stops at 3 km and disappears on the arch — by adding a pure, deterministic,
non-destructive plant-cover tinting pass for `OverviewData` bands behind
`?flags=overview-plants`. Grounded in `docs/design/12-living-world.md` ("a forest that
turns into a green stain and then a colour on the arch") and
`docs/design/03-procedural-generation.md` (ring-native life palettes following star light
and province biome distribution), the overlay translates terrestrial and wall producer
abundances sampled from `worldgen-ecology-grid`'s committed `current` state and linear
foliage/bark pigments from `worldgen-tree-of-life` into per-texel linear RGB canopy blends
over `OverviewData.albedo`. Operating strictly at overview scale without touching
`generateOverview`, full-detail `heightAt`, or water texels keeps M1/M1.5 overview goldens
bit-for-bit intact, mirrors `applyInlandWater`'s row-band model so split bands match
full-map outputs byte-for-byte, and refreshes idempotently as ecology or seasons evolve.

## Consumes

- `OverviewData`, `Rgb`, `RingKey`, `floorMod` from `@arcward/core` (zero branching on
  open `ringClass` or `starClass` ids per decision `2026-12-08-open-ring-classes`;
  `OverviewData.albedo` is RGBA8 **linear** RGB bytes with `A = 255` for water and
  `A = 0` for land, matching `packages/worldgen/src/overview/overview.ts`).
- `PlantSpecies` (`TreeSpecies` / `GroundcoverSpecies` linear RGB `leafColours: readonly [Rgb, Rgb]` and `barkColour: Rgb`) from `@arcward/content`.
- `clamp`, `lerp`, `smoothstep` from `@arcward/detmath` (strictly Layer-4 exact arithmetic
  — zero banned host `Math.sin` / `Math.cos` / `Math.pow` / `Math.exp` / `Math.random`).
- `overviewTexelCoords` (and `generateOverview`, `overviewSize`, `splitOverviewRows` in
  tests) from `packages/worldgen/src/overview/overview.ts`.
- Numeric altitude and shoreline fade bounds matching the existing placement envelope in
  `packages/worldgen/src/life/placement/density.ts` (`1400..2100 m` treeline taper and
  `0..6 m` soft shoreline taper from `0.55` to `1.0`, read-only reference; do not call
  full-detail `plantCover` or `heightAt` inside the overview loop, as metre-scale octaves
  and valley carving both exceed the overview budget and alias coarse texels).
- `ctx.waterLevelM` convention from `RingContext` (`packages/worldgen/src/context/ring-context.ts`), passed explicitly as `waterLevelM: number`.
- From `worldgen-tree-of-life` (`packages/worldgen/src/life/tree-of-life/`):
  - `Species` (`id`, `baseColour`, optional `plant`) and `TreeOfLife` (`biosphere.ringKey`,
    `species`).
- From `worldgen-ecology-grid` (`packages/worldgen/src/ecology/`):
  - `EcologyFoodWeb` (`species: readonly EcologySpeciesEntry[]`), `EcologyGrid`
    (`ringKey`, `layout`, `foodWeb`), and `sampleEcologyInto(grid, sNorm, uNorm, out)`
    (default bilinear sampling over toroidal `s` and clamped `u`, reading strictly from
    the committed `grid.current` buffer so calls remain read-only and never observe
    uncommitted `grid.next` writes).

## Produces

Under `packages/worldgen/src/overview/plants/` (re-exported additively from
`packages/worldgen/src/index.ts`):

- Canonical feature flag & tuning constants:
  - `OVERVIEW_PLANTS_FLAG = 'overview-plants'` (downstream integration gate; existing
    `generateOverview` output stays unchanged when absent).
  - `OVERVIEW_PLANT_MAX_BLEND = 0.78`: default upper cap on linear canopy opacity in
    `[0, 1]` so dense forests read unmistakably on the arch without erasing macro-terrain
    variation.
  - `OVERVIEW_PLANT_HALF_SAT = 0.45`: default positive half-saturation constant for the
    exact rational coverage curve
    `cover = clamp(maxBlend * (effectiveBiomass / (effectiveBiomass + halfSat)), 0, maxBlend)`.
  - `OVERVIEW_TREE_BARK_WEIGHT = 0.15`: default linear mix weight of `plant.barkColour`
    into the midpoint of `plant.leafColours[0]` and `plant.leafColours[1]` for
    `plant.kind === 'tree'` (`0` for `plant.kind === 'groundcover'`).
  - `OVERVIEW_TREE_CANOPY_GAIN = 1.0` and `OVERVIEW_GROUNDCOVER_CANOPY_GAIN = 0.55`:
    default relative canopy weighting for tree vs ground-cover (or `plant`-less
    terrestrial/wall producer) ecology slots.
  - `OVERVIEW_PLANT_ALT_START_M = 1400`, `OVERVIEW_PLANT_ALT_END_M = 2100`,
    `OVERVIEW_PLANT_SHORE_MIN = 0.55`, and `OVERVIEW_PLANT_SHORE_HEIGHT_M = 6`.
- Compact palette table (`packages/worldgen/src/overview/plants/palette.ts`):
  - `OverviewPlantPaletteOptions`: `{ barkWeight?: number; treeCanopyGain?: number; groundcoverCanopyGain?: number }`.
  - `OverviewPlantPalette`:
    - `readonly ringKey: RingKey`
    - `readonly speciesCount: number` (equals `grid.foodWeb.species.length`)
    - `readonly mask: Uint8Array` (`1` for terrestrial/wall producer slots where
      `entry.role === 'producer' && entry.habitat !== 'sea' && entry.habitat !== 'air'`;
      `0` for all fauna roles as well as `'sea'` and `'air'` entries)
    - `readonly isTree: Uint8Array` (`1` when active and `species.plant?.kind === 'tree'`,
      else `0`)
    - `readonly r: Float32Array`, `readonly g: Float32Array`, `readonly b: Float32Array`
      (pre-clamped linear RGB canopy colours in `[0, 1]`, indexed by ecology slot)
    - `readonly canopyGain: Float32Array` (non-negative relative weight per ecology slot;
      `0` whenever `mask[i] === 0`).
  - `buildOverviewPlantPalette(tree: TreeOfLife, grid: Pick<EcologyGrid, 'ringKey' | 'foodWeb'>, opts?: Readonly<OverviewPlantPaletteOptions>): OverviewPlantPalette`:
    - Validates `tree.biosphere.ringKey === grid.ringKey` and checks every slot `i` in
      `grid.foodWeb.species` resolves to `sp = tree.species[entry.speciesIndex]` with
      `sp !== undefined && sp.id === entry.id` (throwing `Error` on mismatch).
    - Validates optional overrides (`barkWeight` finite in `[0, 1]`; `treeCanopyGain` and
      `groundcoverCanopyGain` finite and `>= 0`; throwing `RangeError` otherwise).
    - For each active terrestrial/wall producer slot (`mask[i] === 1`): averages
      `sp.plant.leafColours[0]` and `sp.plant.leafColours[1]` per linear channel when
      `sp.plant` is present, mixes in `sp.plant.barkColour` by `barkWeight` for
      `kind === 'tree'` (`canopyGain = treeCanopyGain`), keeps pure leaf midpoint for
      `kind === 'groundcover'` (`canopyGain = groundcoverCanopyGain`), and falls back to
      `sp.baseColour` with `canopyGain = groundcoverCanopyGain` when `sp.plant` is
      `undefined`, clamping each channel to `[0, 1]`. Inactive slots store `0` across
      `isTree`, `r`, `g`, `b`, and `canopyGain`.
- Per-texel sampling and band overlay (`packages/worldgen/src/overview/plants/apply.ts`):
  - `OverviewPlantSample`: `{ r: number; g: number; b: number; cover: number }`.
  - `createOverviewPlantSample(): OverviewPlantSample` (returns `{ r: 0, g: 0, b: 0, cover: 0 }`).
  - `OverviewPlantBlendOptions`: `{ maxBlend?: number; halfSat?: number }`.
  - `ApplyOverviewPlantsOptions`: extends `OverviewPlantBlendOptions` with optional
    `dirtyRows?: readonly [number, number]`, `densityScratch?: Float32Array`, and
    `sampleScratch?: OverviewPlantSample`.
  - `sampleOverviewPlantColorInto(grid: EcologyGrid, palette: Readonly<OverviewPlantPalette>, sNorm: number, uNorm: number, heightM: number, waterLevelM: number, densityScratch: Float32Array, out: OverviewPlantSample, opts?: Readonly<OverviewPlantBlendOptions>): OverviewPlantSample`:
    - Validates `palette.ringKey === grid.ringKey` and
      `palette.speciesCount === grid.layout.speciesCount` (`Error` on mismatch),
      `densityScratch.length >= grid.layout.speciesCount`, finite `waterLevelM`,
      `maxBlend` finite in `[0, 1]`, and `halfSat` finite `> 0` (`RangeError` otherwise),
      without mutating `out` on failure.
    - Wraps `sNorm` via `floorMod(sNorm, 1)` and clamps `uNorm` to `[-1, 1]`.
    - When `!Number.isFinite(heightM)`, `heightM <= waterLevelM`, `maxBlend === 0`, or (with
      `heightAboveWaterM = heightM - waterLevelM`, matching `density.ts` when
      `waterLevelM === 0`) the treeline factor
      `altFactor = heightAboveWaterM <= OVERVIEW_PLANT_ALT_START_M ? 1 : 1 - smoothstep(OVERVIEW_PLANT_ALT_START_M, OVERVIEW_PLANT_ALT_END_M, heightAboveWaterM)`
      is `<= 0`, resets `out` to `{ r: 0, g: 0, b: 0, cover: 0 }` and returns `out` without
      querying the ecology grid.
    - Calls `sampleEcologyInto(grid, sWrap, uClamped, densityScratch)` (default bilinear
      mode), skips slots where `palette.mask[i] === 0` or `d = densityScratch[i]` is
      non-finite or `<= 0`, accumulates `w = d * palette.canopyGain[i]` and linear RGB
      sums, applies
      `shoreFactor = heightAboveWaterM >= OVERVIEW_PLANT_SHORE_HEIGHT_M ? 1 : OVERVIEW_PLANT_SHORE_MIN + (1 - OVERVIEW_PLANT_SHORE_MIN) * smoothstep(0, OVERVIEW_PLANT_SHORE_HEIGHT_M, heightAboveWaterM)`,
      and computes `effectiveBiomass = totalWeight * altFactor * shoreFactor` and
      `cover = clamp(maxBlend * (effectiveBiomass / (effectiveBiomass + halfSat)), 0, maxBlend)`.
    - Guards `totalWeight <= 0 || cover <= 0` by resetting `out` to
      `{ r: 0, g: 0, b: 0, cover: 0 }` so reused `out` objects never retain stale RGB and
      division by zero cannot occur.
  - `applyOverviewPlants(base: Readonly<OverviewData>, target: OverviewData, grid: EcologyGrid, palette: Readonly<OverviewPlantPalette>, waterLevelM: number, opts?: Readonly<ApplyOverviewPlantsOptions>): boolean`:
    - Purely writes tinted RGBA8 linear albedo bytes into `target.albedo` using `base` as
      the read-only reference band (`base` and `target` may alias for one-shot stamping;
      passing an unmodified `base` band with a separate `target` band guarantees repeated
      seasonal or ecology refreshes stay strictly idempotent with zero cumulative
      darkening). Never mutates `base` (when `target !== base`), never mutates
      `target.heights`, and never touches rows outside the clamped `[yStart, yEnd)` range.
    - Performs all validation before writing any byte to `target.albedo`:
      - `base.width` and `base.height` are positive safe integers; `base.rows = [r0, r1]`
        are safe integers satisfying `0 <= r0 <= r1 <= base.height` (`RangeError`).
      - `bandTexels = base.width * (r1 - r0)` satisfies
        `Number.isSafeInteger(bandTexels * 4)` (matching `generateOverview`), with
        `base.albedo.length >= bandTexels * 4`, `target.albedo.length >= bandTexels * 4`,
        and `base.heights.length >= bandTexels` (`RangeError`).
      - `target.ringKey`, `grid.ringKey`, and `palette.ringKey` all equal `base.ringKey`;
        `target.width === base.width`, `target.height === base.height`,
        `target.rows[0] === r0`, `target.rows[1] === r1`;
        `palette.speciesCount === grid.layout.speciesCount` (`Error`).
      - `waterLevelM` is finite; `maxBlend` is finite in `[0, 1]`; `halfSat` is finite
        `> 0`; if `opts?.densityScratch` is passed, its length is
        `>= grid.layout.speciesCount` (`RangeError`).
      - If `opts?.dirtyRows` is provided, both entries are safe integers with
        `dirtyRows[0] <= dirtyRows[1]` (`RangeError`). Intersects with `[r0, r1)` via
        `yStart = Math.max(r0, dirtyRows[0])`, `yEnd = Math.min(r1, dirtyRows[1])`;
        returns `false` when `yEnd <= yStart`.
    - Allocates `densityScratch` / `sampleScratch` at most once per call when omitted
      (zero per-texel heap allocations).
    - For each texel `(x, y)` with `y` in `[yStart, yEnd)` and `x` in `[0, width)`:
      - When `base.albedo[o + 3] === 255` (protecting both coarse seas and inland
        lakes/rivers stamped by `applyInlandWater`) or `base.heights[idx] <= waterLevelM`,
        copies `base.albedo[o..o + 3]` verbatim into `target.albedo[o..o + 3]` without
        sampling the ecology grid.
      - Otherwise evaluates `{ sNorm, uNorm } = overviewTexelCoords(x, y, width, height)`
        and calls `sampleOverviewPlantColorInto(...)` with `base.heights[idx]` and
        `waterLevelM`. When `sample.cover === 0`, copies `base.albedo[o..o + 3]` verbatim
        (avoiding float round-trip drift); when `sample.cover > 0`, blends each linear
        channel as
        `Math.round(clamp(lerp(bC / 255, sample.c, sample.cover), 0, 1) * 255)` and copies
        `base.albedo[o + 3]` unchanged into `target.albedo[o + 3]`.
      - Returns `true` iff at least one byte written to `target.albedo` changed from its
        previous value in `target.albedo`.
- Barrel export (`packages/worldgen/src/overview/plants/index.ts`) re-exported additively
  from `packages/worldgen/src/index.ts`.
- Unit tests (`packages/worldgen/src/overview/plants/plants.test.ts`).

## Steps

1. **Tests first** in `packages/worldgen/src/overview/plants/plants.test.ts`:
   - Palette construction & validation: `buildOverviewPlantPalette` selects only
     terrestrial/wall `producer` slots (zeroing fauna, `'sea'`, and `'air'` entries),
     blends `leafColours` midpoint with `barkColour` by `barkWeight` for trees only, falls
     back to `baseColour` when `plant` is `undefined`, rejects mismatched `ringKey`,
     out-of-range `speciesIndex`, mismatched `species.id`, and invalid option ranges with
     explicit `Error` / `RangeError`.
   - Water, alpha, treeline, and height invariance: texels with `base.albedo[o + 3] === 255`
     (including simulated inland-water stamps), texels at or below `waterLevelM`, and
     texels at or above `waterLevelM + OVERVIEW_PLANT_ALT_END_M` retain identical
     `base.albedo` bytes; alpha is preserved on every texel; `base.albedo` and
     `target.heights` remain untouched when `target !== base`.
   - Palette sensitivity across star light & open ring classes: comparing seeded yellow
     vs cooler red-shifted star spectra produces visibly distinct mean vegetated linear
     overview albedo (tracking `worldgen-tree-of-life`'s foliage baseline); a synthetic
     custom `ringClass` / `starClass` spec runs cleanly with no branching errors.
   - Ecology & devastation response: boosting a terrestrial producer via `applyCellDelta`
     moves the corresponding overview texel's linear RGB monotonically toward that
     species' palette colour; depleting biomass (or stepping a devastated `damageQ16 = 65_535`
     region until producer density drops relative to an undamaged twin) moves albedo back
     toward bare `base.albedo`; boosting a fauna slot alone changes zero bytes.
   - Band equivalence, seam wrap, `dirtyRows`, and idempotency: applying
     `applyOverviewPlants` across bands produced by `splitOverviewRows(height, 4)` matches
     a single `[0, height)` call byte-for-byte; `sNorm` wraps seamlessly across `0` / `1`
     (`x = 0` neighbours `x = width - 1`); passing `dirtyRows` updates only the clamped
     intersection with `band.rows` and returns `false` when disjoint; calling
     `applyOverviewPlants` a second time with the same `base` and `grid` produces
     identical `target.albedo` bytes and returns `false`.
   - Zero-mutation error contract: mismatched `ringKey`, band dimensions, `rows`,
     undersized buffers, inverted/non-integer `dirtyRows`, non-finite `waterLevelM`, or
     invalid `maxBlend` / `halfSat` throw without altering a single byte of `target.albedo`
     (and `sampleOverviewPlantColorInto` leaves `out` unchanged on throw).
   - Existing overview invariance & timing check: confirm `generateOverview` output bytes
     are unchanged, record a deterministic checksum fixture for a compact seeded tinted
     overview, and time a full `16,384 × 32` (`524,288`-texel) pass in Node (real budget
     `< 40 ms` total CPU inside `worldgen-overview`'s `300 ms` pool budget; assert
     `< 10 * 40 ms` = `400 ms` in tests per `AGENTS.md` rule 9 and print median/p95 ms).
2. Implement `packages/worldgen/src/overview/plants/palette.ts`.
3. Implement `packages/worldgen/src/overview/plants/apply.ts`.
4. Add `packages/worldgen/src/overview/plants/index.ts` and append additive export lines to
   `packages/worldgen/src/index.ts`.
5. Run `node tools/check/src/cli.ts` (verifying Layer-4 rules, zero banned `Math.*`, and
   task files), `biome check`, `pnpm --filter @arcward/worldgen typecheck`, and
   `pnpm --filter @arcward/worldgen test`. Record measured `16,384 × 32` median/p95 CPU
   latency and compact fixture checksum in
   `docs/log/YYYY-MM-DD-worldgen-overview-plants.md`.

## Definition of done

- All tests in `packages/worldgen/src/overview/plants/plants.test.ts` pass, including
  full-vs-banded byte equivalence, water/alpha/height preservation, fauna/aquatic
  exclusion, star-spectrum tinting contrast, ecology-delta sensitivity, idempotent
  re-application returning `false`, and fail-closed zero-mutation validation.
- Full-ring `16,384 × 32` (`524,288` texels) overlay median runtime is under `40 ms` in
  Node (test fails only at `10x` = `400 ms`; measured median and p95 recorded in the log)
  with zero per-texel heap allocations in the inner loop.
- `pnpm check` passes cleanly (`biome`, `tsc --noEmit`, `tools/check`, and all existing
  `@arcward/worldgen` tests and M1/M1.5 overview goldens remain bit-for-bit unchanged).
- Note on skeleton flag: this task delivers a pure, deterministic Layer-4 worldgen library
  with no visible runtime change on its own (logged per `docs/tasks/README.md`). Default
  overview output is unchanged; wiring `applyOverviewPlants` into overview jobs/render
  uploads behind `?flags=overview-plants` with `apps/web/src/flags/overview-plants.ts` and
  a preview URL check is scoped to a follow-up integration task.
- Log file committed at `docs/log/YYYY-MM-DD-worldgen-overview-plants.md` with measured
  timings and verification summary.

## Out of scope

- Modifying `packages/worldgen/src/overview/overview.ts`, `inland-water.ts`, or `job.ts`
  (this library composes cleanly over `OverviewData` without changing M1/M1.5 overview
  generation or goldens).
- Adding new `GenJob` fields or message types in `packages/core` (separate additive
  `contract` PR if ecology snapshot sync to workers requires one).
- Wiring live worker overview tinting, periodic dirty-row arch uploads after ecology
  ticks, `apps/web/src/flags/overview-plants.ts`, and real-GPU preview verification
  (follow-up integration task depending on `worldgen-overview-plants`).
- Explicit scorched/dead-litter tinting straight from `grid.damageQ16` beyond biomass
  depletion already reflected in `grid.current` (optional follow-up once arch visuals are
  reviewed).
- Cloud cover or atmospheric haze changes on the arch (`render-clouds`, `render-sky`).
- Replacing M1's local 256 m tile placement (`packages/worldgen/src/life/placement/`) with
  generated `TreeOfLife` flora or live ecology modulation (separate M3 integration task).
