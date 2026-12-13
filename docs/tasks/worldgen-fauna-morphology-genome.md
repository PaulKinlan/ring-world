---
id: worldgen-fauna-morphology-genome
title: "Deterministic MorphologyGenome derived from TreeOfLife and ring physics"
milestone: M4
wave: 40
package: packages/worldgen
owns:
  - packages/worldgen/src/fauna/morphology-genome.ts
  - packages/worldgen/src/fauna/morphology-genome.test.ts
  - packages/worldgen/src/fauna/types.ts
  - packages/worldgen/src/fauna/catalog.ts
  - packages/worldgen/src/fauna/index.ts
  - packages/worldgen/src/fauna/public.ts
  - packages/worldgen/src/fauna/fauna.test.ts
  - packages/worldgen/src/fauna/golden-cases.ts
depends_on: [worldgen-fauna, worldgen-tree-of-life]
critical_path: true
size: M
design: [72-spore-procedural-uniqueness-and-world-experiences.md, 12-living-world.md, 01-physics-and-scale.md]
---

## Goal

Extend `packages/worldgen/src/fauna/` with a deterministic `MorphologyGenome` generator derived from each ring's `TreeOfLife` (`Biosphere`, `Lineage`, `Species`) and physical parameters (`gravityG`, `star`, `atmosphere.density`, `strangeness`, `duskResponse`) so every generated `FaunaSpecies` carries rich, physically grounded modular anatomy (spine proportions, gravity-coupled limb topology, aerodynamic wing/fin aspect ratios, skull/eye/crest traits, dorsal ornaments, dusk bioluminescence, and a 32-bit `genomeHash`) ready for Pillar 1B's parametric spline-kit assembler (`#5675`), tracked in `#5671` (decision `docs/decisions/2026-12-13-wave-40-procedural-uniqueness-and-living-diversity.md`).

## Consumes

- `packages/worldgen/src/life/tree-of-life/{biosphere.ts,lineages.ts,species.ts}` (`Biosphere`, `Lineage`, `Species`, `gravityHeightScale`, `DuskResponse`, `Symmetry`)
- `packages/worldgen/src/fauna/{types.ts,catalog.ts}` (`FaunaBodyPlan`, `FaunaSurface`, `ActivityCycle`, `FaunaSpecies`, `FaunaCatalog`, `generateFaunaCatalog`)
- `@arcward/detmath` (`clamp`, `lerp`, `dpow`, `dsqrt`, `dcos`, `dsin`, `smoothstep`) and `@arcward/rng` (`deriveSeed`, `Pcg32`) — strictly zero `Math.sin/cos/pow/atan2` or `Math.random`
- `docs/design/72-spore-procedural-uniqueness-and-world-experiences.md` (§3.1 exact `MorphologyGenome` schema and physics couplings)

## Produces

- `packages/worldgen/src/fauna/morphology-genome.ts` (`<= 600` LOC):
  - Exports `TailTipKind`, `LegStance`, `WingOrFinKind`, `SkullShape`, `HeadCrestKind`, `DorsalOrnamentKind`, `FaunaPatternKind`, `MorphologySpineProfile`, `MorphologyLimbTopology`, `MorphologyWingOrFin`, `MorphologyHeadProfile`, `MorphologyDorsalOrnament`, `MorphologySurfaceMaterial`, and `MorphologyGenome`.
  - `deriveMorphologyGenome(input: DeriveMorphologyInput): MorphologyGenome`: pure, bit-exact deterministic synthesizer deriving:
    - **Spine & torso (`spineProfile`):** 5 normalized segment fractions (`stationLengths` summing to `1.0`), `dorsalArch`, `chestDepth`, `pelvisWidth`, `tailRatio`, `tailTipKind`, and `ribSuperExp`.
    - **Gravity-coupled limbs (`limbTopology`):** `limbPairs` (`0..4` aligned with `FaunaSpecies.limbCount`), `legStance` (`columnar` biased at high `gravityG >= 1.2`, `digitigrade` at `<= 0.9`, `fin` for `shoaler`, `hover-strut` for `construct`), `upperRatio`, `lowerRatio`, `footSpread`, and `limbThickness` scaled via `gravityHeightScale(gravityG)`.
    - **Aerodynamic foils (`wingOrFin`):** `spanRatio`, `aspectRatio`, `sweepDeg`, and `dihedralDeg` coupled directly to wing-loading proxy `gravityG / clamp(atmosphere.density, 0.25, 3.0)` (thin air -> wide high-aspect membrane sails / double-vanes; dense air -> compact manoeuvrable pinions / buoyant foils).
    - **Head & sensory anatomy (`headProfile`):** `skullShape`, `neckRatio`, `headScale`, `eyeSize` (boosted for `crepuscular`/`nocturnal` and `duskResponse === 'sharp'`), `eyeCount` (`2` at low strangeness `<= 0.35`, unlocking `4 | 6` as strangeness rises), `crestKind`, and `crestScale`.
    - **Dorsal ornaments (`dorsalOrnament`):** `kind`, `segmentCount` (`0..8`), and `ridgeHeight` aligned to `bodyPlan`, `surface`, and `strangeness`.
    - **Surface & dusk bioluminescence (`surfaceMaterial`):** `surface`, `biolumIntensity` (`[0, 1]`), linear `biolumRgb` (`[0.02, 0.95]`), `patternKind`, and `patternScale`.
    - **Deterministic cache key:** non-zero uint32 `genomeHash` computed strictly from all quantized genome fields so equal genomes produce identical hashes and distinct species/seeds produce distinct hashes.
- `packages/worldgen/src/fauna/types.ts` & `catalog.ts`:
  - Adds additive `readonly morphology: MorphologyGenome` onto `FaunaSpecies` without breaking any existing field or existing `generateFaunaCatalog()` consumer.
- `packages/worldgen/src/fauna/index.ts` & `public.ts`:
  - Re-exports `MorphologyGenome`, its union types, and `deriveMorphologyGenome` (already re-exported through `packages/worldgen/src/index.ts`, requiring zero edits to `packages/worldgen/src/index.ts`).

## Steps

1. Write unit & property tests first in `packages/worldgen/src/fauna/morphology-genome.test.ts` verifying:
   - Bit-exact determinism across repeated calls for the same `(RingSpec, speciesKey)`.
   - Physical monotonicity: low gravity (`0.3 g`) produces taller/slenderer limb ratios than high gravity (`1.6 g`); thin air (`0.4x`) produces wider wing `aspectRatio` than thick air (`2.0x`); high strangeness (`0.9`) unlocks multi-eye & alien ornament variants while low strangeness (`0.1`) stays grounded; crepuscular/nocturnal species under `duskResponse === 'sharp'` emit stronger `biolumIntensity` than diurnal orbital species.
   - Structural invariants across 200+ generated species: finite bounds, `stationLengths` sum within `1e-6` of `1.0`, `limbPairs * 2 === limbCount` (for legged plans), non-zero `genomeHash`, distinct rings yield distinct `genomeHash` distributions.
   - Performance guard: `<= 0.05 ms` per species / `<= 1.0 ms` per full ring catalog (asserted at `10x` = `10 ms` per `AGENTS.md` Rule 9, printing measured time).
2. Implement `packages/worldgen/src/fauna/morphology-genome.ts` (`<= 600` LOC) using only `@arcward/detmath`, `@arcward/rng`, and original hard-SF identifiers (`tools/check/src/ip-hygiene.ts` clean).
3. Wire `morphology` onto `FaunaSpecies` inside `packages/worldgen/src/fauna/types.ts` and `catalog.ts`, keeping `place.ts` untouched (`683/683` LOC frozen cap).
4. Export new types and `deriveMorphologyGenome` via `packages/worldgen/src/fauna/index.ts` and `public.ts`. Update `fauna.test.ts` and `golden-cases.ts` with golden morphology fingerprints across 5 ring classes and strangeness `[0.1, 0.5, 0.9]`.
5. Run `pnpm --filter @arcward/worldgen test:node` and `TURBO_FORCE=true pnpm check --strict`.
6. Record measured timings and golden fingerprints in `docs/log/YYYY-MM-DD-worldgen-fauna-morphology-genome.md`.

## Definition of done

- Every `FaunaSpecies` in `generateFaunaCatalog()` carries a deterministic, physically coupled `MorphologyGenome` with verified monotonicity across gravity, air density, star/light scheme, and strangeness.
- `morphology-genome.ts <= 600` LOC, `place.ts` untouched (`<= 683` LOC), zero edits to `packages/core/**` or `packages/worldgen/src/index.ts`, zero `Math.sin/cos/pow/atan2` or `Math.random` calls, zero IP-hygiene violations.
- Derivation runs in `<= 0.05 ms` per species (`<= 1.0 ms` full catalog), `placeFaunaCell` adds `0` allocations, and `pnpm check --strict` passes cleanly.

## Out of scope

- WebGPU geometry assembly, vertex buffers, or shader updates (`render-fauna-modular-mesh-assembler`, `#5675`).
- `packages/core/**` contract changes or `sim-fauna` behaviour modifications.
- Flora grammars (`#5673`) or micro-ecology passes (`#5672`, `#5676`).
