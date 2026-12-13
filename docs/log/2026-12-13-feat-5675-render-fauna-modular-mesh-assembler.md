# 2026-12-13 — Wave 40 Pillar 1B: Parametric Spline-Kit Modular Fauna Assembler & Atlas (Refs `#5675`)

Author: `[antigravity gemini-4-neon]` (initial staging) -> `[antigravity gemini-4-neon-high]` (un-mirroring & live `#5671` integration)

## What changed (Un-mirrored Against Live `#5671` — Zero Overlap with `#5648`)

Deleted the temporary `genome-mirror.ts` shim after merging `#5671` (`worldgen-fauna-morphology-genome`) from `origin/main`, promoted the verified `#5671` `MorphologyGenome` contract directly onto `packages/render/src/fauna/types.ts` (including optional `morphology?: MorphologyGenome` on `FaunaSpeciesRenderSpec`), kept `packages/render` layer-6 isolated (zero runtime `@arcward/worldgen` dependency and zero `pnpm-lock.yaml` edits), and verified end-to-end live `@arcward/worldgen` `generateFaunaCatalog(...)` -> `ModularFaunaAtlas` compilation across low-g, high-g, M-class, and G-class rings. Kept `meshes.ts`, `batch.ts`, `pass.ts`, `fauna.wgsl`, `skins.ts`, `glb-override.ts`, and `packages/core/**` untouched while `#5648` (`PR #5696`) finishes:

- **`packages/render/src/fauna/types.ts`**: Added canonical `#5671` `MorphologyGenome` & trait union/profile interfaces alongside `FaunaBodyPlan`/`FaunaSurface` and extended `FaunaSpeciesRenderSpec` with `readonly morphology?: MorphologyGenome`.
- **`packages/render/src/fauna/modular/sample-genomes.ts`**: Test/workbench-only synthetic genome generator (`createSampleMorphologyGenome`, `hashMorphologyGenome`, trait arrays) importing `MorphologyGenome` from `../types.ts`; deleted `packages/render/src/fauna/modular/genome-mirror.ts`.
- **`packages/render/src/index.ts`**: Exported `ModularFaunaAtlas`, `assembleModularFaunaMesh`, `MODULAR_FAUNA_LOD_TRI_LIMITS`, `MAX_FAUNA_SPECIES_SLOTS`, `NO_MODULAR_FAUNA_FLAG`, `skinLayerForBodyPlan`, and `MorphologyGenome` contract types for Layer 7 `@arcward/web` consumers.
- **`apps/web/src/fauna/modular-worldgen-integration.test.ts`**: Bidirectional TypeScript assignability proof (`@arcward/worldgen` `MorphologyGenome` / `FaunaSpecies` <-> `@arcward/render` `MorphologyGenome` / `FaunaSpeciesRenderSpec`) plus live `generateFaunaCatalog(...)` compilation through `ModularFaunaAtlas` across low-g (`0.35g`), high-g (`1.8g`), M-class red dwarf, and G-class exotic rings verifying all geometry invariants, genuine Spore silhouette diversity, cache-hit deduplication, `?flags=no-modular-fauna` cleanup, and zero GPU buffer leaks.
- **Live `#5671` Physical Range Calibration (`parts-body.ts`, `parts-head.ts`, `parts-limbs.ts`)**: Calibrated superellipse `ribSuperExp` (`n in [1.7..3.5]` -> `2/n`), head-relative `eyeSize` (`[0.07..0.25] * headScale`), gravity-coupled grazer `baselineBodyZ`, and thin-air glider `spanRatio`/`aspectRatio` ceilings to match live `#5671` `deriveMorphologyGenome` output ranges (still `<= 592` LOC max).
- **`packages/render/src/fauna/modular/mesh-builder.ts`** (`531` LOC): Zero-allocation reusable flat typed-array welded smooth-normal & crease-angle geometry builder (`SplineMeshBuilder`) with flat CSR adjacency lists and inline linked crease splits, emitting exact `48 B` (`FAUNA_VERTEX_FLOATS = 12`) vertices with outward CW winding (`frontFace: 'cw'`), uniform terrestrial grounding (`minZ = 0`), and sky/joint/ground baked AO.
- **`packages/render/src/fauna/modular/primitives.ts`** (`266` LOC) & **`spline-kit.ts`** (`423` LOC): Parametric Catmull-Rom superellipse spline tube loft (`addSplineTube`), NACA-style cambered airfoil loft (`addAirfoil`), oriented ellipsoids (`addEllipsoid`), tapered beveled 3D plates/crests (`addPlate`), and toroidal ring-thrusters (`addRing`).
- **`packages/render/src/fauna/modular/parts-body.ts`** (`585` LOC): Spine/torso/neck/tail loft driven by `stationLengths`, `dorsalArch`, `chestDepth`, `pelvisWidth`, `ribSuperExp`, and `tailRatio`; all 5 `tailTipKind` modules (`whip`, `fluke`, `plume`, `club`, `bifurcated`); all 6 `dorsalOrnament` kinds (`none`, `spine-plates`, `sail-fin`, `shell-carapace`, `plume-tufts`, `sensor-mast`); lateral dusk bioluminescence nodes (`MAT.emissive`, self-lit `ao = 1.0`); and exact `BodyMountPoints` sockets.
- **`packages/render/src/fauna/modular/parts-limbs.ts`** (`335` LOC): Articulated `0..4` bilateral limb pairs across all 5 `LegStance` topologies (`columnar`, `digitigrade`, `sprawled`, `fin`, `hover-strut`) plus all 6 `WingOrFinKind` modules (`none`, `feathered-pinion`, `membrane-sail`, `double-vane`, `pectoral-foil`, `ring-thruster`) driven by `spanRatio`, `aspectRatio`, `sweepDeg`, and `dihedralDeg`, preserving exact `fauna.wgsl` `partId` (`0..5`) procedural animation zones.
- **`packages/render/src/fauna/modular/parts-head.ts`** (`371` LOC): All 5 `SkullShape` modules (`beaked`, `snouted`, `domed`, `crested`, `sensor-pod`), `2 | 4 | 6` recessed eyes (`MAT.eye` + socket AO anchors), all 6 `HeadCrestKind` modules (`none`, `frill`, `antler`, `horn-pair`, `fin-ridge`, `antenna-array`), and cranial bioluminescence bulbs.
- **`packages/render/src/fauna/modular/assemble.ts`** (`415` LOC) & **`public.ts`** (`66` LOC): Adaptive budget-aware 3-LOD compiler (`computeLodBudget`, `assembleModularFaunaMesh`) guaranteeing uniform normalized `bodyLength = 1.0`, strict terrestrial grounding, and `MODULAR_FAUNA_LOD_TRI_LIMITS` (`LOD0: 900–2,600`, `LOD1: 300–550`, `LOD2: 110–190`).
- **`packages/render/src/fauna/modular-atlas.ts`** (`251` LOC): Per-ring `ModularFaunaAtlas` managing up to `MAX_FAUNA_SPECIES_SLOTS = 32` species keyed by `(speciesId, genomeHash)`, Wave 39 `#5648` `skinLayerForBodyPlan` mapping (`0..4`), `?flags=no-modular-fauna` fallback, deterministic GPU buffer `.destroy()` on ring switch/flag toggle/destroy, and zero-allocation `O(1)` `resolveSlot` / `resolveLodRange` warm lookups.
- **`packages/render/src/fauna/modular/assemble.test.ts`** & **`packages/render/src/fauna/modular-atlas.test.ts`**: Exhaustive winding, unit-normal, 48 B stride, UV/AO/material/partId, extreme min/max & 50-species matrix, determinism, compile-budget, deduplication, VRAM cleanup, and zero-allocation warm lookup tests.

## Measured Performance & Geometry Budgets

| Metric | Budget | Measured |
| --- | --- | --- |
| 3-LOD species compile (warm steady-state Node) | `<= 1.20 ms` | **`0.656 ms`** (`-45%` vs budget) |
| 3-LOD species compile (`@arcward/perfkit` `measureBudget`) | `<= 1.20 ms` (`10x` guard `12.0 ms`) | **`best = 0.904 ms`**, **`normalised = 0.574 ms`** (`factor = 1.57`) |
| `LOD0` triangles across 50-species matrix + extremes | `900 – 2,600` | **`1,630 – 1,926`** |
| `LOD1` triangles across 50-species matrix + extremes | `300 – 550` | **`378 – 482`** |
| `LOD2` triangles across 50-species matrix + extremes | `110 – 190` | **`144 – 156`** |
| Vertex stride / outward CW winding / attribute errors | `48 B` / `0` / `0` | **`48 B` / `0` / `0`** across 65+ synthesized species |
| Terrestrial foot grounding (`grazer`, `burrower`) | `\|minZ\| <= 0.015` | **`0.000`** across all 3 LODs |
| Max source LOC (all new non-test `.ts` files) | `<= 600` LOC | Max **`585` LOC** (`parts-body.ts`) |

## Part-1 Verification (Zero Chromium — Un-mirrored Against Live `#5671`)

- `pnpm --filter @arcward/render typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/render lint`: PASS (`1,280` files checked, `0` errors, `0` warnings)
- `pnpm --filter @arcward/render test:node`: PASS (`333/333` test files, `2,391/2,391` tests; `assemble.test.ts` `best = 0.615 ms` vs `1.2 ms` budget)
- `pnpm --filter @arcward/web typecheck` & `lint`: PASS (`0` errors)
- `apps/web/src/fauna/modular-worldgen-integration.test.ts`: PASS (`2/2` tests — live `generateFaunaCatalog` species across low-g, high-g, M-class red dwarf, and G-class rings compiled through `ModularFaunaAtlas`)
- `node tools/check/src/cli.ts --skip-bundle-budget`: PASS (all `22` repo checks green, including `layers`, `imports`, `dead-code`, `ip-hygiene`, `test-hygiene`, `pr-quality-guards`, `ratchets`)

## Next Steps (Once `#5648` Merges to `main`)

1. Merge `origin/main` with landed `#5648` (`PR #5696`) and wire `ModularFaunaAtlas` into `FaunaPass` (`pass.ts <= 956` LOC net `<= 0` delta) alongside Wave 39 `#5648` `@group(3)` tintable UV skins, plus pass `sp.morphology` in `apps/web/src/fauna/boot.ts` `buildRenderSpecs`.
2. Run browser fauna tests under `[chromium-slot]`, capture workbench gallery screenshots, and flip PR from draft (`Refs #5675`) to Ready (`Closes #5675`).
