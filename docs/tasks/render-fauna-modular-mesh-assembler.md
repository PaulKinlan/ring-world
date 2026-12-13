---
id: render-fauna-modular-mesh-assembler
title: "Deterministic modular parametric spline-kit creature assembler replacing static 5-plan meshes"
milestone: M4
wave: 40
package: packages/render
owns:
  - packages/render/src/fauna/modular/**
  - packages/render/src/fauna/modular-atlas.ts
  - packages/render/src/fauna/modular-atlas.test.ts
  - packages/render/src/fauna/types.ts
  - packages/render/src/fauna/pass.ts
  - packages/render/src/fauna/pass.test.ts
  - packages/render/src/fauna/pass.browser.test.ts
depends_on: [worldgen-fauna-morphology-genome, render-fauna-meshes-v2]
critical_path: true
size: L
design: [72-spore-procedural-uniqueness-and-world-experiences.md, 71-offline-nano-banana-pbr-asset-forge.md, 12-living-world.md, 34-rendering-pipeline.md]
---

## Goal

Build a deterministic modular parametric spline-kit creature assembler under `packages/render/src/fauna/modular/` and a species-keyed `ModularFaunaAtlas` replacing the 5 static archetype meshes with unique per-species synthesized silhouettes driven by `MorphologyGenome` (`#5671`), while preserving the exact `48 B` vertex stride (`FAUNA_VERTEX_FLOATS = 12`), 3 LODs, `partId` (`0..5`) procedural animation zones, Wave 39 `#5648` tintable Nano Banana 3 UV skin compatibility, `<= 1.2 ms` per-species mesh compile, and `0` per-frame CPU allocations in `FaunaPass.encode()` (tracked in `#5675`, decision `docs/decisions/2026-12-13-wave-40-procedural-uniqueness-and-living-diversity.md`).

> **Parallel start note (`AGENTS.md`):** This task may begin immediately in parallel with `#5671` using an isolated local `MorphologyGenome` interface mirror inside `packages/render/src/fauna/modular/genome-mirror.ts` matching `docs/tasks/worldgen-fauna-morphology-genome.md`. Keep the PR draft until `#5671` merges, then delete the mirror and import `MorphologyGenome` cleanly. Coordinate any merge touching `packages/render/src/fauna/pass.ts` with Wave 39 `#5648` (`models-fauna-nano-banana-skins`).

## Consumes

- `MorphologyGenome` from `packages/worldgen/src/fauna/morphology-genome.ts` (`#5671`, or local mirror until merged)
- `packages/render/src/fauna/types.ts` (`FAUNA_VERTEX_FLOATS = 12`, `FAUNA_VERTEX_BYTES = 48`, `FAUNA_MATERIAL_ID`, `FAUNA_LOD_COUNT = 3`, `FAUNA_LOD_DISTANCES_M`, `FaunaMeshRange`, `FaunaSpeciesRenderSpec`)
- `packages/render/src/fauna/fauna.wgsl` (`partId` `0..5` procedural locomotion/flap/tail deformation & Wave 39 `#5648` `@group(3)` derivative-TBN tintable UV skin layout: `u` nose-to-tail, `v` ventral-to-dorsal)
- `docs/design/72-spore-procedural-uniqueness-and-world-experiences.md` (§3.2 modular pipeline & budgets)

## Produces

- `packages/render/src/fauna/modular/spline-kit.ts` (`<= 600` LOC):
  - Reusable smooth-normal welded Catmull-Rom spline tube loft, superellipse cross-section evaluator, cambered airfoil foil loft, sculpted ellipsoid/bevelled plate builder, outward CW winding verifier (`frontFace: 'cw'`), area-weighted smooth vertex normals with crease-angle hard-edge splits, sky/joint baked per-vertex AO, continuous body-space `(u, v)` unwrapper, and `FAUNA_VERTEX_FLOATS = 12` (`48 B`) interleaved buffer packer.
- `packages/render/src/fauna/modular/parts-body.ts` (`<= 600` LOC):
  - Parametric torso, neck, tail, tail-tip (`whip`, `fluke`, `plume`, `club`, `bifurcated`), and dorsal ornament (`spine-plates`, `sail-fin`, `shell-carapace`, `plume-tufts`, `sensor-mast`) emitters driven by `spineProfile` and `dorsalOrnament`.
- `packages/render/src/fauna/modular/parts-limbs.ts` (`<= 600` LOC):
  - Parametric `0..4`-pair limb builders (`columnar`, `digitigrade`, `sprawled`, `fin`, `hover-strut`) grounded strictly to `minZ = 0` for `grazer`/`burrower`, plus wings/sails/foils/ring-thrusters (`feathered-pinion`, `membrane-sail`, `double-vane`, `pectoral-foil`, `ring-thruster`) tagged with `partId` (`2 = left`, `3 = right`) so existing WGSL procedural gait & flap animation works automatically.
- `packages/render/src/fauna/modular/parts-head.ts` (`<= 600` LOC):
  - Parametric skull shapes (`beaked`, `snouted`, `domed`, `crested`, `sensor-pod`), `2 | 4 | 6` recessed eyes (`MAT_EYE`), crests/frills/antlers/horns/antennae (`MAT_CREST` / `MAT_HORN`), and dusk bioluminescence emitters (`MAT_EMISSIVE`).
- `packages/render/src/fauna/modular/assemble.ts` (`<= 600` LOC) + unit tests:
  - `assembleModularFaunaMesh(genome: MorphologyGenome): ModularFaunaMesh`: deterministically compiles all 3 LODs (`LOD0: 900–2,600 tris`, `LOD1: 300–550 tris`, `LOD2: 110–190 tris`), normalized to `bodyLength ≈ 1.0`, `+x` forward, `+y` right, `+z` up, grounded `minZ = 0` for terrestrial plans, in `<= 1.2 ms` per species.
- `packages/render/src/fauna/modular-atlas.ts` (`<= 600` LOC) + `modular-atlas.test.ts`:
  - `ModularFaunaAtlas` managing up to `MAX_FAUNA_SPECIES_SLOTS = 32` resident species per ring keyed by `(speciesId, genomeHash)`, lazily compiling on ring load / first batch encounter, uploading compact GPU vertex/index ranges, mapping `bodyPlan -> skinLayer` for Wave 39 `#5648` UV skins, and falling back silently to the 5 legacy static plans when `morphology` is absent or `?flags=no-modular-fauna` is set.
- `packages/render/src/fauna/types.ts` & `packages/render/src/fauna/pass.ts`:
  - Extends `FaunaSpeciesRenderSpec` with optional `readonly morphology?: MorphologyGenome`.
  - Wires `ModularFaunaAtlas` cleanly inside `FaunaPass` with **net `<= 0` LOC growth** in `pass.ts` (frozen god-file cap `956/956` LOC — extract helper glue into `modular-atlas.ts`!) and `0` per-frame CPU allocations in `encode()`.

## Steps

1. Write unit tests first in `packages/render/src/fauna/modular/assemble.test.ts` and `packages/render/src/fauna/modular-atlas.test.ts` verifying:
   - Exact `FAUNA_VERTEX_BYTES = 48` stride, finite positions/normals (`|n| ≈ 1.0`), valid `[0, 1]` UVs and AO, valid `partId` (`0..5`) and `materialId` (`0..7`), outward CW winding, and terrestrial foot grounding (`|minZ| <= 0.015`).
   - Triangle counts strictly within `[900..2600]` (LOD0), `[300..550]` (LOD1), `[110..190]` (LOD2) across all 5 body plans and extreme gravity/air-density/strangeness genomes.
   - Determinism: identical `MorphologyGenome` emits byte-identical vertex & index buffers; distinct genomes emit visually distinct vertex bounding profiles & topologies.
   - Performance budget: `<= 1.2 ms` per species compile for all 3 LODs combined (asserted at `10x` = `12 ms` per `AGENTS.md` Rule 9, printing measured compile time).
   - `ModularFaunaAtlas` slot deduplication, ring reset cleanup (GPU buffer destroy, zero VRAM leak), `?flags=no-modular-fauna` fallback, and `0` allocations during warm `encode()`.
2. Implement `spline-kit.ts`, `parts-body.ts`, `parts-limbs.ts`, `parts-head.ts`, and `assemble.ts` (every non-test file `<= 600` LOC; keep `meshes.ts` untouched at `3327/3327` LOC and `batch.ts` untouched at `618/618` LOC).
3. Implement `modular-atlas.ts` and wire it cleanly into `packages/render/src/fauna/pass.ts` while keeping `pass.ts <= 956` LOC. Verify compatibility with Wave 39 `#5648` `@group(3)` UV skins.
4. Run `pnpm --filter @arcward/render test:node`, `pnpm --filter @arcward/render test:browser` (fauna pass tests), and `TURBO_FORCE=true pnpm check --strict`.
5. Capture workbench gallery screenshots (`packages/render/workbench/fauna.html`) across at least 6 distinct synthesized species (low-g strider, high-g armoured grazer, thin-air sail-glider, alien multi-eye burrower, luminous shoaler, Builder construct) and log timings in `docs/log/YYYY-MM-DD-render-fauna-modular-mesh-assembler.md`.

## Definition of done

- Every `FaunaSpecies` with a `MorphologyGenome` compiles deterministically into a unique 3-LOD modular mesh (`48 B` vertex stride, `<= 1.2 ms` compile, outward CW normals, valid UV seams for Wave 39 skins, grounded feet, intact `partId` gait/flap animation).
- `FaunaPass.encode()` runs with `0` per-frame CPU allocations; `?flags=no-modular-fauna` cleanly restores the 5 legacy plans; ring switches destroy prior atlas buffers with zero GPU memory leaks.
- `meshes.ts` untouched (`3327` LOC), `pass.ts <= 956` LOC, `batch.ts <= 618` LOC, all new non-test `.ts` files `<= 600` LOC, zero `@arcward/core` edits, zero IP-hygiene violations, and `pnpm check --strict` green.

## Needs a real GPU

- Run `pnpm bench --gpu-check` (Apple Metal 3) comparing `FaunaPass` GPU time with 50 mixed synthesized species vs. the 5 legacy static meshes (`<= +0.15 ms` delta @ LOD0/LOD1; `0.00 ms` @ LOD2).
- Capture before/after Metal 3 screenshots in `packages/render/workbench/fauna.html` and live preview (`?flags=fauna`) across at least two contrasting ring seeds demonstrating distinct modular anatomy paired with tintable UV skins and dusk bioluminescence.

## Out of scope

- `MorphologyGenome` generation rules in `packages/worldgen` (`#5671`).
- Offline Nano Banana 3 skin authoring (`#5648`).
- Ambient micro-ecology passes (`#5672`, `#5676`).
