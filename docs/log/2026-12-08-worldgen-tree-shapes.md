# 2026-12-08 worldgen-tree-shapes (issue #82)

Tool: Antigravity (`[antigravity hydrogen-l-tf-xhigh]`). Branch `antigravity/worldgen-tree-shapes-82` (from `origin/main` `ee79020`).

## Goal

Implement procedural tree mesh generation (`growTree`), worker job handler (`life/shapes/job.ts` for `genTreeMesh`), golden fingerprints (`golden/1-dev/tree-shapes.json`), tests, and interactive orbit workbench (`packages/worldgen/workbench/tree.html`) per `docs/tasks/worldgen-tree-shapes.md`.

## What was done

1. **Deterministic 3D geometry & mesh builder ([geom.ts](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/worldgen/src/life/shapes/geom.ts))**
   - Parallel-transported right-handed frames (`orthonormalFrame`), axis rotation (`rotateAroundAxis`), normalized frustum bark tubes with outward CCW winding (`emitTube`, locked ground ring `y = 0`, `attrs.y = 0`, closed branch tips), closed manifold leaf hulls (`emitLeafHull`) with area-weighted vertex normals, and uniform `finalize(targetHeightM)` height normalization + exact bounds computation.
   - All trig/sqrt/pow operations use `@arcward/detmath` (`dcos`, `dsin`, `dpow`, `dsqrt`, `clamp`, `lerp`) for bit-identical Node and Chromium Wasm determinism.
2. **Closed 3D foliage cluster primitives ([foliage.ts](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/worldgen/src/life/shapes/foliage.ts))**
   - `card`: asymmetric 4-sided 3D leafy cushions (`6` verts, `8` tris) for `crimson-dome`, `ember-parasol`, `orchid-spire`, `sunburst-crown`.
   - `needle`: forked 2-wedge pine/larch bough sprays (`10` verts, `12` tris at LOD 0; `5` verts, `6` tris at LOD 1) for `frost-larch` and `glacier-cone`.
   - `frond`: arched 2-segment V-ribbed 3D blades (`10` verts, `16` tris at LOD 0; `6` verts, `8` tris at LOD 1) for `mirror-willow` (slender weeping curtains) and `turquoise-frond` (broad sweeping palm plumes).
   - Zero coplanar faces and strict outward CCW winding across every foliage triangle so canopies shade cleanly under both `cullMode: 'back'` and `cullMode: 'none'`.
   - `mergeLeafSitesForLod1` merges sibling sites into ~1/4–1/5 as many larger clusters while preserving canopy silhouette.
3. **Species-driven growth & LOD 0/1 synthesis ([grow.ts](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/worldgen/src/life/shapes/grow.ts))**
   - Supports excurrent central-leader whorls (`cone`, `column`, `frost-larch`) and decurrent multi-level branching (`round`, `umbrella`, `mirror-willow`), including `levels = 2` palm-umbrella geometry (`turquoise-frond`).
   - Packs LOD 0 (`<= 6,000` tris) and LOD 1 (drops the last branch level + merges leaves, `<= 800` tris) into shared `[positions, normals, attrs, indices]` buffers.
4. **Worker handler & exports ([job.ts](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/worldgen/src/life/shapes/job.ts), [index.ts](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/worldgen/src/index.ts))**
   - Auto-discovered `genTreeMesh` worker handler transferring all 4 backing ArrayBuffers.
   - Public `growTree` export from `@arcward/worldgen`.
   - Temporary contract mirror in `contract.ts` awaits merge of `#80` (`contract-plants` in `@arcward/core`), at which point `contract.ts` will be deleted and imports switched to `@arcward/core`.
5. **Interactive WebGL2 Workbench ([tree.html](file:///Users/paulkinlan/.gemini/jetski/worktrees/6c5bdb62-7fe9-44da-98ff-df0b49ec2b41/swarm-worldgen-terrain-902b61c6/packages/worldgen/workbench/tree.html))**
   - Pick any tree species, ring seed name, variant `0..3`, LOD `0/1`, toggle `attrs.y` wind sway and 2m scale grid, orbit/zoom 3D view.
   - Captured & visually verified screenshots of all 8 tree species + LOD 1 comparisons in headless Chromium with zero console/page errors.

## Measurements

### Golden species summary (`GOLDEN_TREE_SEED`, variant `0`)

| Species | Crown / Leaf | LOD 0 tris | LOD 1 tris | `heightM` | `radiusM` |
| --- | --- | ---: | ---: | ---: | ---: |
| `crimson-dome` | `round` / `card` | 2,717 | 598 | 28.43 m | 18.75 m |
| `ember-parasol` | `umbrella` / `card` | 2,352 | 432 | 15.49 m | 11.18 m |
| `frost-larch` | `weeping` / `needle` | 2,993 | 479 | 7.64 m | 4.63 m |
| `glacier-cone` | `cone` / `needle` | 4,102 | 626 | 11.69 m | 6.46 m |
| `mirror-willow` | `weeping` / `frond` | 2,650 | 345 | 11.13 m | 8.26 m |
| `orchid-spire` | `column` / `card` | 3,101 | 667 | 21.21 m | 2.82 m |
| `sunburst-crown` | `round` / `card` | 2,638 | 582 | 16.73 m | 8.58 m |
| `turquoise-frond` | `umbrella` / `frond` | 2,406 | 292 | 14.61 m | 9.06 m |

### Chromium performance (`perf.browser.test.ts`, worker budget `20 ms`)

- Measured across 4 variants × 4 repetitions per species after JIT warmup (`chromium-isolated`):
  - `crimson-dome`: `0.676 ms/variant`
  - `ember-parasol`: `0.379 ms/variant`
  - `frost-larch`: `0.721 ms/variant`
  - `glacier-cone`: `0.780 ms/variant`
  - `mirror-willow`: `0.469 ms/variant`
  - `orchid-spire`: `0.569 ms/variant`
  - `sunburst-crown`: `0.391 ms/variant`
  - `turquoise-frond`: `0.324 ms/variant`
  - **Summary:** mean **`0.539 ms`**, max **`0.780 ms`** (~25× faster than `20 ms` budget).

### Checks

- `pnpm check` passed (`node tools/check/src/cli.ts`: layers, imports, determinism, task files, wgsl; `turbo run typecheck lint test --affected`: 9/9 tasks passed across `@arcward/worldgen`, `@arcward/sim`, `@arcward/web`, root).
- Remaining step before marking PR `#305` ready: merge `#80` (`contract-plants`, PR `#308`) once landed on `main`, delete temporary `contract.ts`, import `TreeMesh` / `TREE_VARIANTS` / `GenJob` / `GenResult` from `@arcward/core`, re-run `pnpm check`, and attach workbench screenshots + clear review.
