---
id: fauna-live-turntable
title: "Show actual seeded species and mesh fallbacks in the fauna turntable"
milestone: M4
wave: 51
package: packages/render
owns:
  - packages/render/workbench/fauna*
  - packages/render/workbench/species-*
depends_on: []
critical_path: false
size: M
design: [72-spore-procedural-uniqueness-and-world-experiences.md]
---

## Goal

The current plan=grazer showcase uses hand-built samples. Species assembled in play can look different because buildFaunaBatchFromItems omits morphology. Make the workbench a trustworthy review surface for the actual modular animals.

## Consumes

Trace workbench/fauna.ts, src/fauna/batch.ts, modular-atlas.ts, modular/sample-genomes.ts and apps/web/src/fauna/modular-flag.ts. The live path forwards MorphologyGenome from the catalog. Respect render package layers.

## Produces

A replayable species fixture selector with ring seed, species ID, actual mesh source, hash and LOD. Document the URL format in the workbench.

## Steps

1. Create deterministic serialized fixture data from real catalog outputs offline and document regeneration. Do not import the web app or worldgen runtime into render. Include two visibly different genomes of the same body plan and one missing morphology case.
2. Inject complete descriptors into the workbench batch. Exercise the actual atlas and report resolved path, including disabled or missing morphology. Keep plan, angle, light, gait, spin, HUD and LOD controls working.
3. Add regression tests for invalid IDs, switching between equal numeric species IDs on different rings and URL round-trip. Compare a descriptor with its field-guide entry.

## Definition of done

- [ ] Show same species in the game and workbench. Provide matching seed, ID, genome hash and mesh path. Capture front, side and three-quarter poses at LOD 0/1/2 with fixed time.
- [ ] Legacy samples remain accessible. Missing genome uses the expected safe fallback. Changing species repeatedly must not grow the atlas past 32 resident slots or leak buffers.
- [ ] Inspect the workbench on the preview. No default gameplay change. Log reproduction commands, seed or environment, measurements and limitations in docs/log. Run pnpm check on the current head with latest main integrated.

## Out of scope

No anatomy edits, species rerolls, gameplay schema changes or replacement of the existing five showcase plans.

## Needs a real GPU

Record browser, adapter, resolution, quality tier, camera, flags and comparative timing on hardware. Link captures outside Git per #5306. Label missing hardware checks explicitly with needs-gpu-check and state what is pending. Software captures can establish composition only.
