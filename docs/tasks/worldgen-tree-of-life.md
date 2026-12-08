---
id: worldgen-tree-of-life
title: "Procedural tree of life: native biosphere, lineages, flora species, and province assemblages"
milestone: M3
wave: 9
package: packages/worldgen
owns:
  - packages/worldgen/src/life/tree-of-life/**
  - packages/worldgen/src/index.ts   # additive export lines only
depends_on:
  - core-contracts
  - rng
  - detmath
  - ringspec
  - content-plant-species
  - worldgen-tree-shapes
  - worldgen-plants
critical_path: false
size: M
design:
  - 01-physics-and-scale.md
  - 03-procedural-generation.md
  - 12-living-world.md
  - 15-province-themes.md
---

## Goal

Give every ring its own deterministic, native procedural phylogeny (`ring spec -> biosphere -> lineages -> species -> province assemblage`) per design 12 and accepted decisions `2026-12-08-life-native-to-the-ring` (L4) and `2026-12-08-life-strangeness-per-ring` (L1). Rather than rolling species independently, a ring roots a small branching phylogeny whose deep lineages inherit shared silhouette, surface, pigment, and ecological traits and specialize into biome-adapted species with hierarchical per-node seed derivation so any single lineage or species can be generated independently without building the rest of the ring. Flora species emit valid `PlantSpecies` (`TreeSpecies | GroundcoverSpecies`) descriptors compatible with existing `growTree`, `speciesDensity`, and `placePlants`, keeping M1's hand-written species catalog and golden outputs completely untouched unless opted into behind `?flags=tree-of-life`.

## Consumes

- `Condition`, `LightScheme`, `Rgb`, `RingKey`, `RingSpec`, `Seed`, `StarSpec` from `@arcward/core`.
- `GroundcoverSpecies`, `MaterialData`, `PlantCrown`, `PlantLeaf`, `PlantShape`, `PlantSpecies`, `ProvinceStyleData`, `Range`, `TreeSpecies`, `materials`, `provinceStyles` from `@arcward/content` (data-driven open tables; never switch on `ringClass` or `starClass` ids per decision `2026-12-08-open-ring-classes`).
- `clamp`, `dcos`, `dpow`, `dsin`, `dsqrt`, `lerp`, `smoothstep` from `@arcward/detmath` (no host `Math.sin`/`Math.cos`/`Math.pow`/`Math.sqrt`/`Math.random`, preserving cross-engine determinism in Layer 4).
- `deriveSeed`, `Pcg32`, `toUnit` from `@arcward/rng`.
- `ringKey` from `@arcward/ringspec`.
- Existing plant mesh generator `growTree(species, speciesIndex, ringSeed, variant)` in `packages/worldgen/src/life/shapes/grow.ts` for compatibility tests (read-only).

Note on shared contracts and layer boundaries:
- `@arcward/worldgen` sits at Layer 4 and cannot import `@arcward/address`. Each lineage and species carries a deterministic `nameSeed: number` (`uint32`) so higher layers can render ring-consistent names using `@arcward/address` phonology machinery later.
- Until a separate additive `contract` PR adds `RingSpec.strangeness` (shared with province themes per `2026-12-08-province-strangeness-per-ring` and `2026-12-08-life-strangeness-per-ring`), `generateBiosphere` derives `strangeness` deterministically in `[0, 1]` via `deriveSeed(spec.seed, 'biosphere:strangeness')` (accepting an optional `strangenessOverride?: number` parameter so callers or tests can sweep familiar-to-alien rings cleanly and swap straight to `spec.strangeness` once landed).

## Produces

Under `packages/worldgen/src/life/tree-of-life/` (re-exported additively from `packages/worldgen/src/index.ts`):

- `TREE_OF_LIFE_FLAG = 'tree-of-life'`: canonical runtime flag name gating activation when wired in a follow-up integration task (M1 defaults stay untouched when absent).
- `gravityHeightScale(gravityG: number): number`: deterministic Euler-buckling trunk height scaling from design 12, `h / h0 = (g / g0)^(-1/3)` using `dpow` with `g0 = 1.0`, clamped smoothly for extreme positive inputs (e.g. `~1.49x` at `0.3 g`, `1.00x` at `1.0 g`, `~0.87x` at `1.5 g`). Rejects non-finite or `<= 0` gravity with `RangeError`.
- `Biosphere` and `generateBiosphere(spec: RingSpec, opts?: TreeOfLifeOptions): Biosphere`:
  - `ringKey: RingKey`, `seed: Seed`, `strangeness: number` (`0..1`), `treeDepth: number` (derived from `spec.condition`: deeper diversified clades on older rings, pinched/sparse survivor profiles on `failing`/`wrecked` rings).
  - Continuous pigment baseline `primaryLeafRgb: Rgb`, `secondaryLeafRgb: Rgb`, `barkBaseRgb: Rgb` derived from `spec.star.colorRGB` and `spec.star.luminositySun` (cooler/redder illumination shifts flora toward darker high-absorption purple/crimson-olive palettes; yellow/white illumination yields familiar green/emerald baselines), widened and rotated smoothly by `strangeness` and clamped to sane linear reflectance bounds.
  - `heightScale: number` (`gravityHeightScale(spec.gravityG)`), `aquaticFraction: number` (from `spec.oceanFraction`), `duskResponse: 'sharp' | 'gradual' | 'erratic'` (from `spec.light.kind` and artificial `condition`), `solarTracking: number` (`0..1`, increasing with effective day length), `diversityFactor: number` & `dominanceSkew: number` (from `spec.condition`, modeling curated balance on `pristine`, wild balance on `weathered`, invasive monoculture skew on `failing`, hardy sparse survivors on `wrecked`).
  - `kingdoms: readonly KingdomId[]`: `'flora'` and `'fauna'`, plus `'drifters'` when `strangeness >= 0.7` (per `2026-12-08-life-strangeness-per-ring`).
  - `lineageCount: number` (integer in `[6, 20]`).
- `Lineage` and `deriveLineage(biosphere: Biosphere, index: number): Lineage`:
  - Seed derived strictly from `deriveSeed(biosphere.seed, 'lineage', index)` so requesting lineage `k` alone yields bit-for-bit identical output regardless of whether siblings were evaluated.
  - Fields: `id`, `index`, `parentIndex: number | null` (branching tree rooted per habitat split), `depth`, `seed`, `nameSeed`, `kingdom: KingdomId`, `habitat: 'sea' | 'land' | 'air' | 'wall'`, `surface: 'bark' | 'scale' | 'fur' | 'chitin' | 'glassy'`, `symmetry: 'bilateral' | 'radial' | 'spiral'`, `baseColour: Rgb`, `accentColour: Rgb`, `sizeRangeM: Range`, `limbCount: number` (`0` for flora), `gait: 'sessile' | 'drift' | 'walk' | 'crawl' | 'swim' | 'wing'`, `floraPlan?: FloraBodyPlan` (shared ancestral `crown`, `leaf`, `trunkTaper`, `branchAngleDeg`, `branchesPerNode`, `lengthRatio`, `levels`, `gravitropism`, `leafSizeM`, `leafDensity`, `barkColour` inherited and perturbed across descendant nodes).
- `Species`, `EcologicalRole`, and `deriveSpecies(biosphere: Biosphere, lineage: Lineage, variantIndex: number, style?: ProvinceStyleData): Species`:
  - Roles from design 12: `'producer' | 'grazer' | 'browser' | 'predator' | 'scavenger' | 'pollinator' | 'decomposer' | 'filter-feeder'`.
  - Seed derived strictly from `deriveSeed(lineage.seed, 'species', variantIndex, style?.id ?? 'base')`.
  - Carries shared lineage traits mutated proportionally to `biosphere.strangeness`, habitat/province adaptation rules (e.g. steeper `ridgeWeight` -> tougher narrower stature and rock rooting; elevated amplitude -> broader altitude band; `paletteOffsets` harmonic tinting), `climateAffinity` (temperature/moisture preferences in normalized units for future ecology & overview coupling), empty forward-compatible `survival: { edible: false; dangerous: false; drops: readonly string[] }` hooks (design 12), and `plant?: PlantSpecies` populated for terrestrial/wall producer flora (`TreeSpecies` or `GroundcoverSpecies`) conforming strictly to `@arcward/content`'s schema bounds (shared: `slopeMaxDeg` in `[0, 90]`, finite positive `heightM[0] <= heightM[1]`, linear RGB channels in `[0, 1]`, `densityPerHa > 0`; `TreeSpecies` only: `shape.levels` integer in `[2, 4]`, `shape.leafDensity` in `(0, 1]`, and valid branching ratios; `GroundcoverSpecies`: omits `shape`).
- `TreeOfLife` and `generateTreeOfLife(spec: RingSpec, opts?: TreeOfLifeOptions): TreeOfLife`:
  - Returns `{ biosphere, lineages, species, flora: readonly PlantSpecies[] }`, guaranteeing every ring with dry capacity yields at least one valid `TreeSpecies` and one valid `GroundcoverSpecies` covering every `ProvinceStyleData` entry in `opts?.provinceStyles ?? provinceStyles`.
- `ProvinceAssemblage`, `AssemblageMember`, and `provinceAssemblage(tree: TreeOfLife, style: ProvinceStyleData, provinceSeed: Seed): ProvinceAssemblage`:
  - Deterministic, normalized relative abundance weights (`sum === 1` within floating-point tolerance when non-empty) assigning species from `tree.species` to ecological roles by fit to `style`, skewed by `biosphere.dominanceSkew` so `failing` rings exhibit occasional dominant monocultures and neighbouring provinces using overlapping styles share lineages smoothly.
  - Pure starting snapshot ready to feed M3's coarse ecology grid (`sim/ecology/`, separate task) without introducing any mutable global state.
- Unit tests (`packages/worldgen/src/life/tree-of-life/tree-of-life.test.ts`) and a committed deterministic golden hash fixture covering reference rings across yellow/red/white star light, gravity extremes, conditions, and low/high strangeness.

## Steps

1. **Tests first** in `packages/worldgen/src/life/tree-of-life/tree-of-life.test.ts`:
   - Determinism: identical `RingSpec` (tested across presets) returns identical JSON output; `deriveLineage(bio, k)` and `deriveSpecies(bio, lin, v, style)` produce identical values when queried directly vs via `generateTreeOfLife`.
   - Open ring/star invariance: passing a synthetic custom `ringClass: 'custom-halo'` and `starClass: 'custom-k'` with valid `colorRGB` / `luminositySun` succeeds without throwing or branching on ids.
   - Physics & palette scaling: verify `gravityHeightScale(0.3)` is `~1.494`, `gravityHeightScale(1.0) === 1.0`, `gravityHeightScale(1.5)` is `~0.874`, invalid gravity throws `RangeError`, low-gravity trees are systematically taller than high-gravity trees for the same seed, and red-shifted low-luminosity stars shift mean linear foliage reflectance darker and less green-dominant than yellow stars.
   - Strangeness & lore invariants: lineage count stays within `[6, 20]`; every lineage's `parentIndex` forms an acyclic rooted forest (`parentIndex === null || parentIndex < index`); `'drifters'` appears iff `strangeness >= 0.7`; different ring seeds produce independent lineages; species descending from the same lineage cluster closer in trait/colour space than species from unrelated lineages.
   - `PlantSpecies` & `growTree` compatibility: every emitted `tree.flora` entry satisfies valid parameter bounds (non-empty `provinceStyles`/`materials`, `heightM[0] > 0`, `heightM[0] <= heightM[1]`, linear RGB in `[0, 1]`; for `kind === 'tree'`, `shape.levels` integer in `{2, 3, 4}` and `shape.leafDensity` in `(0, 1]`; for `kind === 'groundcover'`, `'shape' in plant === false`), every known `ProvinceStyleData` is covered by at least one tree and one groundcover species, and feeding generated `TreeSpecies` entries directly into `growTree(species, idx, spec.seed, 0)` yields non-empty finite vertex/index buffers.
   - Condition & assemblage checks: `provinceAssemblage` weights are finite, positive, deterministic, sum to `1`, preserve role diversity on `weathered` rings, and show higher concentration (Herfindahl index) on `failing` rings than `pristine`/`weathered` averaged over a seed sample.
   - Golden snapshot hash test and timing check (`generateTreeOfLife` well below `10x` the `2 ms` target budget, printing the measured median/p95 in ms per `AGENTS.md` rule 9).
2. Implement `biosphere.ts` (`gravityHeightScale`, star-spectrum linear pigment mapping, `generateBiosphere`).
3. Implement `lineages.ts` (habitat split roots, acyclic branching clades, inherited `FloraBodyPlan` and creature skeleton metadata).
4. Implement `species.ts` (biome/province adaptation rules, `PlantSpecies` projection, survival hook placeholders).
5. Implement `assemblage.ts` (affinity scoring, condition dominance skew, normalized `provinceAssemblage`).
6. Add `index.ts` exporting the subtree cleanly, append additive export lines to `packages/worldgen/src/index.ts`, and verify zero usage of banned nondeterministic `Math.*` functions via `node tools/check/src/cli.ts`.

## Definition of done

- All tests in `packages/worldgen/src/life/tree-of-life/tree-of-life.test.ts` pass, including determinism, independent node derivation, `growTree` mesh-generation compatibility, and the golden hash fixture.
- `generateTreeOfLife` median runtime is under `2 ms` in Node (test assertion fails only at `10x` = `20 ms`, measured median and p95 recorded in the task log).
- `pnpm check` passes cleanly (`biome`, `tsc --noEmit`, `tools/check` layers/imports/determinism/task-files, and existing `@arcward/worldgen` tests and goldens remain bit-for-bit unchanged).
- Note on skeleton flag: this task delivers a pure, deterministic worldgen library with no visible effect on its own (logged per `docs/tasks/README.md`). Default runtime flora stays unchanged; switching generated `tree.flora` into worker `placePlants`/`genTreeMesh` jobs and the deployed page behind `?flags=tree-of-life` is scoped cleanly to a follow-up integration PR.
- Log file written at `docs/log/YYYY-MM-DD-worldgen-tree-of-life.md` with exact measured timings and sample summaries across star classes and strangeness levels.

## Out of scope

- Adding `RingSpec.strangeness` to `@arcward/core` (separate additive `contract` PR shared with province themes).
- Replacing M1's hand-written `plantSpecies` inside `placePlants`, `speciesDensity`, `packages/worldgen/src/worker.ts`, or `packages/render/src/trees/` (follow-up `?flags=tree-of-life` integration task, plus `apps/web/src/flags/tree-of-life.ts`).
- Human-readable species name strings from `nameSeed` (higher-layer `@arcward/address` task mirroring `address-feature-names`).
- Standalone workbench page displaying generated clades/trees (`packages/worldgen/workbench/tree-of-life.html`, follow-up task).
- Coarse whole-ring ecology grid simulation (`sim/ecology/`), seasons/migrations, creature meshes/IK/agents, and authored creature kits (separate M3 tasks under design 12).
- Moving the buckling-height equation (`h / h0 = (g / g0)^(-1/3)`) into `docs/design/01-physics-and-scale.md` (separate doc edit noted in design 12).
