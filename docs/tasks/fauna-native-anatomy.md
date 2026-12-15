---
id: fauna-native-anatomy
title: "Give grazers, burrowers and gliders distinct anatomy across all mesh detail levels"
milestone: M4
wave: 52
package: packages/render
owns:
  - packages/render/src/fauna/modular/parts-*.ts
  - packages/render/src/fauna/modular/assemble*.ts
depends_on: [fauna-live-turntable]
critical_path: false
size: M
design: [72-spore-procedural-uniqueness-and-world-experiences.md]
---

## Goal

Improve recognizable body structure before tuning colour. A grazer should visibly carry weight, a burrower should look able to dig, and a glider should read as a winged animal while resting.

## Consumes

Start with the real species fixture URLs, buildBodySpine, buildHeadAndSensors, buildLimbsAndFoils and MODULAR_FAUNA_LOD_TRI_LIMITS. Read the gait weights in src/fauna/fauna.wgsl before adding vertices.

## Produces

Updated genome-driven modular part builders. Keep existing atlas keys, UVs, joint weights, body dimensions and the 48-byte vertex ABI.

## Steps

1. Freeze representative genome tests before sculpting. For the reed grazer, deepen chest, taper flank, shape muzzle and ears, articulate hock and wrist and split the foot. Sweep leaf-like horns only on compatible genomes.
2. Give burrowers a low shoulder mass and scooped forefeet. Give gliders a clean leading edge, fold line and steering tail. Keep limb count, skull, crest and tail choices faithful to the genome.
3. Retain the dominant contour at lower detail. Check seams, normal continuity, winding, UV stretching, contact height, bounding extents and deterministic byte output across extreme and typical seeds.

## Definition of done

- [ ] Maintain triangle ranges 900–2600, 300–550 and 110–190 for LOD 0/1/2 and measure the existing 1.2 ms assembly target per species. Test all five plans for regressions.
- [ ] Provide side-by-side untextured silhouettes and shaded turntables for two seeds per target plan. No detached limbs, collapsed foils, pop at transitions or changed simulation hitboxes.
- [ ] Verify the opt-in path on the deployed skeleton and confirm unchanged behaviour with it off. Log reproduction commands, seed or environment, measurements and limitations in docs/log. Run pnpm check on the current head with latest main integrated.

## Out of scope

No combat, new species schema, GLB pipeline changes, gait timing or universal replacement of all plans.

## Needs a real GPU

Record browser, adapter, resolution, quality tier, camera, flags and comparative timing on hardware. Link captures outside Git per #5306. Label missing hardware checks explicitly with needs-gpu-check and state what is pending. Software captures can establish composition only.
