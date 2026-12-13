---
id: worldgen-flora-and-province-mutations
title: "Procedural alien flora grammars (5 canopy archetypes), star-spectrum pigments, and ring-seeded province mutations"
milestone: M4
wave: 40
package: packages/worldgen
owns:
  - packages/worldgen/src/life/tree-of-life/flora-grammar.ts
  - packages/worldgen/src/life/tree-of-life/flora-grammar.test.ts
  - packages/worldgen/src/life/tree-of-life/index.ts
  - packages/worldgen/src/life/tree-of-life/public.ts
  - packages/worldgen/src/life/shapes/alien-canopies.ts
  - packages/worldgen/src/life/shapes/alien-canopies.test.ts
  - packages/worldgen/src/life/shapes/grow.ts
  - packages/worldgen/src/life/shapes/foliage.ts
  - packages/worldgen/src/life/shapes/public.ts
  - packages/worldgen/src/context/province-mutations.ts
  - packages/worldgen/src/context/province-mutations.test.ts
  - packages/worldgen/src/context/public.ts
depends_on: [worldgen-tree-of-life, worldgen-tree-shapes]
critical_path: false
size: M
design: [72-spore-procedural-uniqueness-and-world-experiences.md, 71-offline-nano-banana-pbr-asset-forge.md, 12-living-world.md, 15-province-themes.md]
---

## Goal

Give every ring its own unmistakable alien botanical architecture and geological colour story by adding deterministic per-ring procedural flora grammars (trunk twist, branching rules, star-spectrum pigment palettes, and 5 alien canopy archetypes — `ribbed-dome`, `spiral-spire`, `lantern-bough`, `terraced-fungal-shelf`, `crystal-reed-cluster`) plus continuous ring-seeded province mutations remixing all 19 PBR surfaces (`0..18`), strata, wetness, roughness, and fog hues without perturbing `ring-v1` terrain heightfields (tracked in `#5673`, decision `docs/decisions/2026-12-13-wave-40-procedural-uniqueness-and-living-diversity.md`).

## Consumes

- `packages/worldgen/src/life/tree-of-life/{biosphere.ts,lineages.ts,species.ts}` (`Biosphere`, `Lineage`, `FloraBodyPlan`, `Species`, `gravityHeightScale`, `rotateLinearHue`, `mixRgb`)
- `packages/worldgen/src/life/shapes/{grow.ts,foliage.ts,geom.ts,root-skirt.ts}` (`MeshBuilder`, `TreeMesh`, `buildSubterraneanRootSkirt`, `emitFoliageSites`)
- `packages/worldgen/src/context/ring-context.ts` (`ProvinceStyleEntry`, `RingContext`, `@arcward/content` `provinceStyles`)
- `@arcward/detmath` & `@arcward/rng` (strictly zero `Math.sin/cos/pow/atan2` or `Math.random`)
- `docs/design/72-spore-procedural-uniqueness-and-world-experiences.md` (§4.1–§4.2 flora grammars & province mutations)

## Produces

- `packages/worldgen/src/life/tree-of-life/flora-grammar.ts` (`<= 600` LOC) + `flora-grammar.test.ts`:
  - `AlienCanopyArchetype = 'ribbed-dome' | 'spiral-spire' | 'lantern-bough' | 'terraced-fungal-shelf' | 'crystal-reed-cluster'`.
  - `FrondCardId = 'crimson-dome-frond' | 'orchid-spire-petal' | 'turquoise-frond-fan' | 'mirror-willow-ribbon'`.
  - `FloraGrammar`: deterministic per-species trunk twist (`trunkTwistRadPerM`), phyllotaxis angle (`phyllotaxisDeg`), branch symmetry, tier count, canopy aspect ratio, `archetype`, `frondCardId`, star-spectrum `leafColours: readonly [Rgb, Rgb]`, `barkColour`, `autumnColour`, optional `duskGlowRgb` & `duskGlowStrength` (for `lantern-bough` and high-strangeness dusk clades).
  - `deriveStarPigmentPalette(star: StarSpec, strangeness: number, rng: Pcg32)` mapping stellar spectral classes (`yellow`, `orange`, `red`, `white`, `binary`) to physically grounded photosynthetic pigment baselines.
  - `deriveFloraGrammar(biosphere: Biosphere, lineage: Lineage, ring: RingSpec): FloraGrammar`, re-exported via `packages/worldgen/src/life/tree-of-life/{index,public}.ts`.
- `packages/worldgen/src/life/shapes/alien-canopies.ts` (`<= 600` LOC) + `alien-canopies.test.ts`:
  - `growAlienCanopyMesh(species: TreeSpecies, grammar: FloraGrammar, variant: number, seed: Seed): TreeMesh`: pure `@arcward/detmath` geometry builder emitting all 5 alien canopy archetypes (`ribbed-dome`, `spiral-spire`, `lantern-bough`, `terraced-fungal-shelf`, `crystal-reed-cluster`) with exact `@arcward/core` `TreeMesh` layout (`positions`, `normals`, `attrs`, `indices`, `lod0Count`, `lod1Count`, subterranean root skirt), strictly bounded to `<= 1,400` tris LOD0 / `<= 320` tris LOD1 in `<= 12 ms` per variant.
  - Thin archetype dispatch hook in `packages/worldgen/src/life/shapes/grow.ts` (keeping `grow.ts <= 898` LOC frozen cap; current `884` -> `<= +14` LOC) and optional frond-card site hints in `foliage.ts` (`<= 600` LOC).
- `packages/worldgen/src/context/province-mutations.ts` (`<= 600` LOC) + `province-mutations.test.ts`:
  - `RingProvinceMutation`: continuous per-ring mutation per `ProvinceStyleData.id` specifying 4 remixed terrain surface layer indices across the 19-surface Wave 39 library (`0..18`, including alien surfaces `13..18`), `snowLayerIndex`, `strataStepMul`, `strataStrengthDelta`, `strataColorA/B`, `wetnessBias`, `roughnessOffset`, `tileScaleMul`, `fogHueShiftRgb`, `paletteOffsetDelta`, and star-synced `canopyColorA/B`.
  - `deriveRingProvinceMutations(spec: RingSpec, biosphere: Biosphere): Readonly<Record<string, RingProvinceMutation>>`, re-exported via `packages/worldgen/src/context/public.ts`.
  - **Zero** mutation of `RingContext` elevation math (`ring-v1` heightfield golden hashes stay bit-exact!).

## Steps

1. Write unit tests first in `flora-grammar.test.ts`, `alien-canopies.test.ts`, and `province-mutations.test.ts` verifying:
   - Determinism bit-for-bit across repeated calls; distinct star classes (`yellow`, `red`, `white`, `binary`) yield measurably distinct photosynthetic hue centroids.
   - All 5 `AlienCanopyArchetype` builders produce valid watertight/finite `TreeMesh` payloads with `<= 1,400` LOD0 tris, `<= 320` LOD1 tris, grounded root skirts, and `<= 12 ms` compile time per variant (`10x` test guard = `120 ms` per Rule 9, printing measured time).
   - `deriveRingProvinceMutations` stays close to base styles at `strangeness = 0.05` and explores all 19 surfaces (`0..18`) + strata/wetness/fog mutations at `strangeness = 0.85`, with all indices strictly in `[0..18]` and RGBs grounded in `[0.02, 0.96]`.
   - Existing `packages/worldgen/src/terrain/golden.test.ts` heightfields remain 100% unchanged.
2. Implement `flora-grammar.ts`, `alien-canopies.ts`, and `province-mutations.ts` (each `<= 600` LOC, pure `@arcward/detmath` + `@arcward/rng`, zero external IP terms).
3. Wire thin dispatch/exports through `grow.ts` (`<= 898` LOC), `foliage.ts` (`<= 600` LOC), and the 3 existing `public.ts` barrels (zero edits to `packages/worldgen/src/index.ts` or `packages/core/**`).
4. Run `pnpm --filter @arcward/worldgen test:node` and `TURBO_FORCE=true pnpm check --strict`.
5. Record measured timings and golden hashes in `docs/log/YYYY-MM-DD-worldgen-flora-and-province-mutations.md`.

## Definition of done

- Per-ring `FloraGrammar` covers all 5 alien canopy archetypes and star-spectrum pigment palettes; `growAlienCanopyMesh` generates valid 2-LOD `TreeMesh` variants within `<= 12 ms` and `<= 1,400 / 320` tris.
- `deriveRingProvinceMutations` produces deterministic continuous mutations over all 19 PBR surfaces, strata, wetness, roughness, and fog hues without changing `ring-v1` elevation golden tests.
- All new non-test `.ts` files `<= 600` LOC, `grow.ts <= 898` LOC, zero edits to `packages/core/**` or `packages/worldgen/src/index.ts`, zero IP-hygiene violations, and `pnpm check --strict` green.

## Out of scope

- Offline Nano Banana 3 frond card packing and WebGPU shader rendering (`render-trees-procedural-canopies-and-fronds`, `#5677`).
- Terrain surface BC5 KTX2 packing (`#5646`, `#5647`).
- Fauna morphologies (`#5671`, `#5675`) or Signature World Experiences (`#5674`, `#5678`).
