# 2026-12-13 — Wave 40 Pillar 1B: Parametric Spline-Kit Modular Fauna Assembler & Atlas (Refs `#5675`)

Author: `[antigravity gemini-4-neon]`

## What changed (Parallel Staging Phase — Zero Overlap with `#5648` / `#5671`)

Staged all new modular parametric fauna geometry, adaptive 3-LOD compilation, and species-keyed GPU atlas management strictly inside new sibling modules under `packages/render/src/fauna/modular/**` and `packages/render/src/fauna/modular-atlas.ts` (zero edits to `meshes.ts`, `batch.ts`, `pass.ts`, `fauna.wgsl`, `skins.ts`, `glb-override.ts`, `types.ts`, `apps/web/**`, or `packages/core/**`), using an isolated local `MorphologyGenome` mirror (`genome-mirror.ts`) while `#5671` and `#5648` land on `main`:

- **`packages/render/src/fauna/modular/genome-mirror.ts`** (`418` LOC): Verbatim local mirror of Design 72 §3.1 `MorphologyGenome` and union trait types (`TailTipKind`, `LegStance`, `WingOrFinKind`, `SkullShape`, `HeadCrestKind`, `DorsalOrnamentKind`, `FaunaPatternKind`), deterministic uint32 `hashMorphologyGenome`, and physics-coupled `createSampleMorphologyGenome` for tests/galleries.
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

## Part-1 Verification (Zero Chromium)

- `pnpm --filter @arcward/render typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/render lint`: PASS (`1,271` files checked, `0` errors, `0` warnings)
- `pnpm --filter @arcward/render test:node`: PASS (`331/331` test files, `2,383/2,383` tests in `8.35s`)
- `node tools/check/src/cli.ts --skip-bundle-budget`: PASS (all `22` repo checks green, including `ratchets` / `dead-code` / `ip-hygiene` / `test-hygiene` / `pr-quality-guards`)

## Next Steps (Once `#5671` & `#5648` Merge to `main`)

1. Merge `origin/main`, delete `packages/render/src/fauna/modular/genome-mirror.ts`, and import `MorphologyGenome` directly from the landed `#5671` contract.
2. Extend `FaunaSpeciesRenderSpec` in `types.ts` with `readonly morphology?: MorphologyGenome` and wire `ModularFaunaAtlas` into `FaunaPass` (`pass.ts <= 956` LOC net `<= 0` delta) alongside Wave 39 `#5648` `@group(3)` tintable UV skins.
3. Run browser fauna tests under `[chromium-slot]`, capture workbench gallery screenshots, and flip PR from draft (`Refs #5675`) to Ready (`Closes #5675`).
