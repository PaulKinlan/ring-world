# 2026-12-09 — Add `tree-of-life.html` Worldgen Workbench (`#1212`)

**Agent:** `antigravity gemini-4-neon` (`m2-world`)  
**Issue:** `#1212` (`Refs #517`, follow-up from `docs/tasks/worldgen-tree-of-life.md`)  
**Branch:** `antigravity/feat-worldgen-tree-of-life-workbench`

## What changed

- Added standalone interactive workbench **`packages/worldgen/workbench/tree-of-life.html`** (`docs/tasks/worldgen-tree-of-life.md` follow-up) enabling visual inspection of any ring's procedural Tree of Life (`generateTreeOfLife`, `gravityHeightScale`, `provinceAssemblage`, `growTree`):
  - Controls for ring name, ring preset (`small`/`bishop`/`orbital`/`tuned`/`great`), star spectrum (`G2V`/`F5V`/`K2V`/`M2V`/`A0V`), condition (`pristine`/`weathered`/`failing`/`wrecked`), gravity (`0.2..2.0 g` with live Euler-buckling height scaling readout), strangeness override (`auto` or `0.00..1.00`, surfacing `'drifters'` at `>= 0.70`), and URL query params (`?name=&preset=&star=&condition=&g=&strangeness=&lod=`).
  - Biosphere telemetry panel + linear-to-sRGB pigment swatches (`Star`, `Bio Leaf 1/2`, `Tree Bark`, `Tree Leaf 0/1`).
  - Clade phylogeny grid showing every rooted lineage (`parentIndex`, `depth`, `kingdom`, `habitat`, `surface`, `symmetry`, `gait`, `floraPlan`, size range, and species counts).
  - Live `provinceAssemblage` relative abundance bar chart with Herfindahl concentration index (`HHI`) across any province style.
  - Interactive WebGL2 3D orbit canvas rendering `growTree` for every generated native tree species (LOD 0 / LOD 1 toggle, variant `0..3` slider, 2 m reference post, star-lit shading, safe DOM-only rendering with zero `innerHTML`).

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/worldgen lint`: **PASS** (`0` issues)
- Zero edits to `packages/worldgen/src/**`, `@arcward/core`, or `pnpm-lock.yaml`.
