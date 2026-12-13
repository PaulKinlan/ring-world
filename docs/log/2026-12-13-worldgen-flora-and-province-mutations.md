# 2026-12-13 · `worldgen-flora-and-province-mutations` (#5673)

- **Owner:** `[antigravity collector-auth gemini-4-neon]`
- **Branch:** `antigravity/feat-5673-worldgen-flora-province-mutations`
- **PR:** `#5686` (`Closes #5673`)
- **Spec:** `docs/tasks/worldgen-flora-and-province-mutations.md`, `docs/design/72-spore-procedural-uniqueness-and-world-experiences.md` (§4.1–§4.2)

## What changed

Strictly inside `#5673`'s owned files (zero edits to `packages/core/**`, `packages/worldgen/src/index.ts`, or `ring-context.ts`):

1. **Per-ring procedural flora grammars & star-spectrum pigments** (`packages/worldgen/src/life/tree-of-life/flora-grammar.ts`, `428` LOC `<= 600`; tests in `flora-grammar.test.ts`; re-exported via `tree-of-life/{index,public}.ts`):
   - `ALIEN_CANOPY_ARCHETYPES`: `'ribbed-dome' | 'spiral-spire' | 'lantern-bough' | 'terraced-fungal-shelf' | 'crystal-reed-cluster'`.
   - `FROND_CARD_IDS`: `'crimson-dome-frond' | 'orchid-spire-petal' | 'turquoise-frond-fan' | 'mirror-willow-ribbon'`.
   - `deriveStarPigmentPalette(star, strangeness, rng)`: maps `yellow` (emerald/olive/gold), `orange` (crimson/vermilion/russet), `red` (plum/burgundy/indigo), `white` (silver-sage/teal/turquoise), `binary` (dual-band complementary peaks), and open custom `StarClass` via `star.colorRGB` to grounded `[0.02, 0.96]` linear RGB palettes with pure `@arcward/detmath` + `@arcward/rng`.
   - `deriveFloraGrammar(biosphere, lineage, ring)`: deterministically derives `archetype`, `frondCardId`, `trunkTwistRadPerM`, `phyllotaxisDeg`, `branchSymmetry`, `tierCount`, `canopyAspectRatio`, `gravityScale`, star-synced `leafColours`/`barkColour`/`autumnColour`, and optional `duskGlowRgb`/`duskGlowStrength` (always active on `lantern-bough` and high-strangeness / sharp-dusk clades).

2. **5-archetype deterministic alien canopy mesh builder** (`packages/worldgen/src/life/shapes/alien-canopies.ts`, `592` LOC `<= 600`; tests in `alien-canopies.test.ts`; thin dispatch in `grow.ts` at `888` LOC `<= 898` frozen cap; optional `frondCardIndex` + `frondCardIndexFor` in `foliage.ts` at `449` LOC `<= 600`; re-exported via `shapes/public.ts`):
   - `growAlienCanopyMesh(species, grammar, variant, seed, speciesIndex?)`: emits exact `@arcward/core` `TreeMesh` layout (`positions`, `normals`, `attrs`, `indices`, 2 LODs, grounded subterranean root skirt) for all 5 archetypes using pure `@arcward/detmath` + `@arcward/rng`.
   - `growTree(species, speciesIndex, ringSeed, variant, grammar?)`: dispatches to `growAlienCanopyMesh` when `grammar` is supplied while keeping legacy `growTree` calls 100% bit-identical.

3. **Continuous ring-seeded province mutations over all 19 PBR surfaces** (`packages/worldgen/src/context/province-mutations.ts`, `266` LOC `<= 600`; tests in `province-mutations.test.ts`; re-exported via `context/public.ts`):
   - `deriveRingProvinceMutations(spec, biosphere, styles?)`: produces a deterministic `RingProvinceMutation` table keyed by `ProvinceStyleData.id`, remixing `[flatCover, slopeTalus, cliffBedrock, wetMargin]` and `snowLayerIndex` across all 19 Wave 39 PBR surfaces (`0..18`, including alien surfaces `13..18`), `strataStepMul`, `strataStrengthDelta`, `strataColorA/B`, `wetnessBias`, `roughnessOffset`, `tileScaleMul`, `fogHueShiftRgb`, `paletteOffsetDelta`, and star-synced `canopyColorA/B`.
   - Stays close to base terrestrial styles at `strangeness = 0.05` and explores all 19 surfaces (`0..18`) + continuous geological/atmospheric shifts at `strangeness = 0.85` with zero perturbation to `ring-v1` heightfields.

## Measured budgets & verification

Measured on Apple Silicon (`node` via `@arcward/perfkit` `measureBudget`, Rule 9 `10x` test guard = `120 ms` vs `12 ms` real budget):

| Archetype | Compile (`raw / norm`) | Budget | LOD0 tris (cap `<= 1,400`) | LOD1 tris (cap `<= 320`) |
| --- | --- | --- | --- | --- |
| `ribbed-dome` | `0.149 ms / 0.149 ms` | `<= 12 ms` | `561` | `165` |
| `spiral-spire` | `0.135 ms / 0.135 ms` | `<= 12 ms` | `798` | `166` |
| `lantern-bough` | `0.117 ms / 0.117 ms` | `<= 12 ms` | `842` | `137` |
| `terraced-fungal-shelf` | `0.103 ms / 0.103 ms` | `<= 12 ms` | `611` | `207` |
| `crystal-reed-cluster` | `0.103 ms / 0.103 ms` | `<= 12 ms` | `905` | `143` |

- **LOC checks:** `flora-grammar.ts` `428 <= 600`, `alien-canopies.ts` `592 <= 600`, `grow.ts` `888 <= 898`, `foliage.ts` `449 <= 600`, `province-mutations.ts` `266 <= 600`.
- **Golden hashes:** `packages/worldgen/src/terrain/golden.test.ts` (20 tiles/preset) and `packages/worldgen/src/life/shapes/golden.test.ts` both passed bit-exact unchanged.
- **Node tests:** `pnpm --filter @arcward/worldgen test:node` passed (`159 passed | 1 skipped`, `878 passed | 1 skipped`).
- **Repo checks & lint:** `node tools/check/src/cli.ts` passed (all 22 checks incl. `determinism`, `ip-hygiene`, `max-loc`, `god-files-allowlist`, `dead-code`, `exports`), `biome check .` (`620` files clean), `tsc --noEmit` clean.
