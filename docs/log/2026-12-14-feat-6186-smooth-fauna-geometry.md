# 2026-12-14 — feat-6186: Organic smooth geometry & lofted silhouettes in modular fauna

- **Issue:** #6186
- **PR:** #6187
- **Branch:** `antigravity/feat-6186-smooth-fauna-geometry` (from `origin/main` `e2c7fbc21`)
- **Owner files:** `packages/render/src/fauna/**` + `docs/log/2026-12-14-feat-6186-smooth-fauna-geometry.md`

## Baseline (2026-12-14)

Command:
`pnpm --filter @arcward/render exec vitest run src/fauna/modular/assemble.test.ts src/fauna/fauna.test.ts src/fauna/modular-atlas.test.ts src/fauna/pass.test.ts`

- 4 test files, 26 tests passed (2.00s)
- 50-species LOD tri ranges: `LOD0=[1630..1926]`, `LOD1=[378..482]`, `LOD2=[144..156]`
- 3-LOD species compile timing: `best=0.647 ms` (`norm=0.237 ms`, `factor=3.51`, real budget `1.2 ms`)

## Changes Implemented

1. **Welded ellipsoid poles (`packages/render/src/fauna/modular/primitives.ts` — `addEllipsoid`):**
   - Emits single shared `northPole` and `southPole` vertices instead of `segU` duplicated pole copies, allowing `SplineMeshBuilder.flushPart()` CSR adjacency to blend continuous smooth normals around skull crowns, eyes, carapaces, tail clubs, and biolum nodes (`creaseDeg = 68`).
2. **Smooth contoured `addPlate` loft (`packages/render/src/fauna/modular/primitives.ts`):**
   - Replaced the flat-shaded 8-corner hexahedron prism (`creaseDeg = 35`) with a closed multi-ring tapered lenticular blade/crest loft (`sides` x `stacks` rings + swept curved silhouette + smooth gradient tone/mat + base/tip caps, `creaseDeg ?? 58`).
3. **Catmull-Rom airfoil & tube shaping (`packages/render/src/fauna/modular/spline-kit.ts`):**
   - Upgraded `addAirfoil` to interpolate span stations (`le`, `te`, `thick`, `camber`) with clamped `catmullRom` across `spanSubdiv` and extend outer wingtip/fin/fluke apexes smoothly along the trailing-swept span direction instead of blunt flat end-caps.
   - Upgraded `addSplineTube` to interpolate cross-section modifiers (`topScale`, `bottomScale`, `ridgeAmp`, `superExp`) smoothly with clamped `catmullRom`.
4. **Adaptive LOD0 silhouette upgrades & modular split (`assemble.ts`, `parts-body.ts`, `parts-ornaments.ts`, `parts-head.ts`, `parts-limbs.ts`):**
   - Extracted dorsal ornament emitters to `parts-ornaments.ts` (`140` LOC) so all non-test source files stay well under the `600` LOC ceiling (`parts-body.ts` `487` LOC).
   - Upgraded LOD0 curves/segments on skulls (`10..14`x`5..8`), tails (`8..12` sides, `subdiv` `2..3`), curved hooked beaks/snouts (`subdiv: 2`, dome tip), horns/antlers/antennae (`6..8` sides, `subdiv: 2`, dome tip), contoured crests/frills/fin-ridges (`sides: 6..8, stacks: 2..3`), wing spars (`5..6` sides, `subdiv: 1..2`, dome caps), fin limbs (`spanSubdiv: 2`), ring thrusters (`24x8`), and bifurcated tail tips (`6..7` sides, dome cap).
   - Added tiered adaptive step-down in `computeLodBudget` (`assemble.ts`) so simple/moderate species receive maximum LOD0 fidelity (~2,060 tris target) while multi-ornament/extreme genomes stay strictly inside `[900..2600]`.
5. **Regression tests (`packages/render/src/fauna/modular/assemble.test.ts`):**
   - Verified welded ellipsoid single-vertex poles, multi-ring contoured `addPlate` geometry, Catmull-Rom airfoil mid-span arch + extended wingtips, and 120 additional randomized genomes (`seeds 50..169`).

## Measurements (Post-Change)

Command:
`pnpm --filter @arcward/render exec vitest run src/fauna/modular/assemble.test.ts src/fauna/fauna.test.ts src/fauna/modular-atlas.test.ts src/fauna/pass.test.ts`

- 4 test files, 27 tests passed (513ms)
- `@arcward/web` `src/fauna/modular-worldgen-integration.test.ts`: 2/2 passed (6.13s)
- 50-species LOD tri ranges: `LOD0=[2030..2214]` (was `[1630..1926]`), `LOD1=[380..476]`, `LOD2=[144..156]`
- 3-LOD species compile timing: `best=0.676 ms` (`norm=0.676 ms`, `factor=1.00`, real budget `1.2 ms`)
- Stage 1 `--browser=none` and Stage 2 `--strict` results pending below.
