---
id: render-trees-procedural-canopies-and-fronds
title: "Colour-free Nano Banana 3 frond alpha-relief cards, alien canopy rendering, and ring-seeded province surface mutations"
milestone: M4
wave: 40
package: packages/render
owns:
  - tools/surfaces/flora-fronds.ts
  - tools/surfaces/flora-fronds.test.ts
  - assets/flora/fronds/**
  - packages/render/src/trees/frond-cards.ts
  - packages/render/src/trees/frond-cards.test.ts
  - packages/render/src/trees/trees.wgsl
  - packages/render/src/trees/palette.ts
  - packages/render/src/trees/pass.ts
  - packages/render/src/terrain/materials/province-mutations.ts
  - packages/render/src/terrain/materials/province-mutations.test.ts
  - packages/render/src/terrain/materials/provinces.ts
depends_on: [worldgen-flora-and-province-mutations, render-trees, surfaces-alien-ring-native-pack]
critical_path: false
size: L
design: [72-spore-procedural-uniqueness-and-world-experiences.md, 71-offline-nano-banana-pbr-asset-forge.md, 15-province-themes.md, 34-rendering-pipeline.md]
---

## Goal

Complete Pillar 2 end-to-end in the renderer by packing Design 71 §3.3's 4 colour-free Nano Banana 3 alien frond alpha-relief card sets (`crimson-dome-frond`, `orchid-spire-petal`, `turquoise-frond-fan`, `mirror-willow-ribbon`) into `assets/flora/fronds/`, binding them lazily to close-range LOD0 alien canopy draws in `TreesPass` (preserving the discard-free `fsOpaque` early-Z path on Band 1 LOD1 and impostors), feeding ring-seeded `FloraGrammar` star-spectrum palettes & lantern-bough dusk glow into `packages/render/src/trees/palette.ts`, and applying `RingProvinceMutation` (`#5673`) across all 19 PBR terrain surfaces (`0..18`), strata, wetness, roughness, and fog hue shifts in `packages/render/src/terrain/materials/` (tracked in `#5677`, decision `docs/decisions/2026-12-13-wave-40-procedural-uniqueness-and-living-diversity.md`).

> **Parallel start note (`AGENTS.md`):** May start in parallel with `#5673` once `#5647` lands using local interface mirrors for `FloraGrammar` / `RingProvinceMutation`, swapping to `@arcward/worldgen` imports once `#5673` merges.

## Consumes

- `FloraGrammar`, `FrondCardId`, `RingProvinceMutation`, `deriveRingProvinceMutations` from `@arcward/worldgen` (`#5673`)
- `tools/surfaces/from-height.ts` (`#5646`, merged) and `tools/surfaces/{bc5.ts,ktx2.ts,png.ts}`
- 19-surface terrain array & `SURFACE_META_SLOTS = 32` from `surfaces-alien-ring-native-pack` (`#5647`)
- `packages/render/src/trees/{pass.ts,trees.wgsl,palette.ts,meshes.ts}` (`TREE_VERTEX_STRIDE_BYTES = 32`, `SpeciesPalette`, Band 0 LOD0 vs Band 1 LOD1 bit-6 draw bucket split)
- `docs/design/71-offline-nano-banana-pbr-asset-forge.md` (§3.3 exact 4 frond prompts & channels) and `docs/design/72-spore-procedural-uniqueness-and-world-experiences.md` (§4.2–§4.3)

## Produces

- `tools/surfaces/flora-fronds.ts` (`<= 600` LOC) + `flora-fronds.test.ts`:
  - Offline Nano Banana 3 -> colour-free `BC5 KTX2` frond card packer emitting per card ID (`crimson-dome-frond`, `orchid-spire-petal`, `turquoise-frond-fan`, `mirror-willow-ribbon`):
    - `<id>.normal.ktx2` (`512x512` `bc5-rg-unorm`, ZLIB, 10 mips, OpenGL `+Y` branching vein normals) + `<id>.normal.png` (`256x256` RGB8 fallback).
    - `<id>.at.ktx2` (`512x512` `bc5-rg-unorm`, ZLIB, 10 mips: `R = SDF/alpha cutout mask`, `G = backlit subsurface transmission thickness`) + `<id>.at.png` (`256x256` RGB8 fallback).
    - `assets/flora/fronds/<id>/{prompt.json,SOURCE.md}` (complete `AGENTS.md` Rule 5 provenance) + `assets/flora/fronds/manifest.json` (`<= 1.20 MB` combined total across all 4 card sets!).
- `packages/render/src/trees/frond-cards.ts` (`<= 600` LOC) + `frond-cards.test.ts`:
  - `createFrondCardLibrary(device, opts)` managing two 4-layer `texture_2d_array<f32>` resources (`frondNormalTex`, `frondAtTex`) initialized immediately to `1x1` neutral placeholders on frame 0 (`+0 B` cold boot on bare `/`), lazily decoding BC5 KTX2 or RGB8 PNG fallbacks post-first-view, with strict relative URL path validation and silent graceful fallback if unavailable.
- `packages/render/src/trees/{palette.ts,trees.wgsl,pass.ts}`:
  - `palette.ts`: accepts optional ring-seeded `FloraGrammar` pigment palettes and dusk lantern-bough glow (gracefully falling back to `@arcward/content` defaults).
  - `trees.wgsl`: on Band 0 (`(bucket.ids.x & 64u) == 0u`, close-range LOD0 leaf fragments), samples colour-free frond vein normals, alpha-tested silhouette cutouts, and backlit subsurface transmission tinted by `SpeciesColor.leafA/leafB/autumn` + `seasonTurnTint` (WebGPU uniformity-compliant!). Preserves the discard-free `fsOpaque` early-Z path on Band 1 (LOD1) and impostor draws (`0` frond taps, `0.00 ms` distant overhead).
  - `pass.ts`: binds frond card library cleanly inside its `2782`-LOC frozen cap (current `2772` -> `<= +10` net LOC delta by keeping all loading/binding helpers in `frond-cards.ts`!).
- `packages/render/src/terrain/materials/province-mutations.ts` (`<= 600` LOC) + `province-mutations.test.ts` + thin hook in `provinces.ts` (keep `provinces.ts <= 600` LOC):
  - `applyRingProvinceMutation(baseSet: ProvinceSurfaceSet, mutation: RingProvinceMutation): ProvinceSurfaceSet` remixing all 19 PBR surface slots (`0..18`), strata spacing/tints, wetness, roughness, canopy macro-albedo, and fog hue shift, with `?flags=no-province-mutations` instant A/B comparison toggle.

## Steps

1. Write unit tests first in `tools/surfaces/flora-fronds.test.ts`, `packages/render/src/trees/frond-cards.test.ts`, and `packages/render/src/terrain/materials/province-mutations.test.ts` covering:
   - Deterministic colour-free frond packing, SDF cutout monotonicity, byte budgets (`<= 300 KB` per card set, `<= 1.20 MB` total), and Rule 5 `prompt.json` / `SOURCE.md` schema checks.
   - `FrondCardLibrary` frame-0 `1x1` placeholder initialization, safe URL path validation, BC5/PNG upload, and graceful `404` fallback.
   - `applyRingProvinceMutation` layer-index bounds (`0..18`), finite uniforms, `?flags=no-province-mutations` bypass, and zero regression on existing `materials.test.ts`.
2. Generate & pack the 4 colour-free Nano Banana 3 frond relief sets via `tools/surfaces/flora-fronds.ts` into `assets/flora/fronds/` with complete Rule 5 provenance.
3. Implement `packages/render/src/trees/frond-cards.ts`, update `palette.ts`, `trees.wgsl`, and `pass.ts` (`<= 2782` LOC), verifying Band 1 LOD1 & impostors stay strictly discard-free.
4. Implement `packages/render/src/terrain/materials/province-mutations.ts` and hook cleanly into `provinces.ts` (`<= 600` LOC).
5. Run `pnpm --filter @arcward/tool-surfaces test`, `pnpm --filter @arcward/render test:node`, `pnpm --filter @arcward/render test:browser` (trees & terrain material suites), and `TURBO_FORCE=true pnpm check --strict`.
6. Record measured asset sizes, GPU timings, and screenshots in `docs/log/YYYY-MM-DD-render-trees-procedural-canopies-and-fronds.md`.

## Definition of done

- All 4 colour-free Nano Banana 3 frond card sets ship under `assets/flora/fronds/` (`<= 1.20 MB` combined, Rule 5 provenance, lazy-loaded post-first-view, `+0 B` bare `/` cold boot).
- Close-range LOD0 alien canopies render crisp backlit frond silhouettes and vein relief tinted by ring star-spectrum palettes while distant LOD1 & impostors retain the discard-free `fsOpaque` path (`0.00 ms` delta).
- Continuous ring-seeded province mutations visibly vary terrain surfaces across all 19 PBR layers, strata, wetness, roughness, and fog hues between distinct ring seeds (`?flags=no-province-mutations` A/B clean).
- `pass.ts <= 2782` LOC, `provinces.ts <= 600` LOC, all new non-test `.ts` files `<= 600` LOC, zero `@arcward/core` edits, zero new npm dependencies, zero IP-hygiene violations, and `pnpm check --strict` green.

## Needs a real GPU

- Run `pnpm bench --gpu-check` (Apple Metal 3) on dense forest & province-boundary vistas verifying `TreesPass` LOD0 GPU delta `<= +0.25 ms`, LOD1/impostors `0.00 ms`, and `TerrainPass` `0.00 ms` extra texture taps.
- Capture Metal 3 screenshots across two contrasting ring seeds (e.g., yellow-star familiar vs. red/binary-star high-strangeness) showing all 5 alien canopy archetypes, backlit frond relief cards, and mutated 19-surface provinces (plus `?flags=no-province-mutations` A/B comparison).

## Out of scope

- Worldgen flora grammar or province mutation derivation (`#5673`).
- Terrain 19-surface atlas packing & `SURFACE_META_SLOTS` resize (`#5647`).
- Fauna modular synthesis (`#5671`, `#5675`) or micro-ecologies (`#5672`, `#5676`).
