# 2026-12-08 worldgen-tree-shapes (issue #82)

Tool: Antigravity. Model `hydrogen-l-tf-xhigh` up to the first ready-for-review push
(`a5d9ba6`); the coordinator then moved this worker to `fable-5.2-xhigh`, which did the
review round below. Branch `antigravity/worldgen-tree-shapes-82`, pull request #305.

## Goal

Procedural tree meshes per `docs/tasks/worldgen-tree-shapes.md`: `growTree`, the
`genTreeMesh` job handler, golden fingerprints, tests and an orbit workbench.

## What was built

All of it is in `packages/worldgen/src/life/shapes/` unless a path says otherwise.

- `geom.ts`: small vector helpers, a frame that is carried along a branch so tubes do not
  twist, and `MeshBuilder` (tapered tubes with a closed tip, closed leaf solids with
  normals derived from their faces, bounds, and the final scale to the target height).
- `foliage.ts`: the three leaf shapes and the merge for level of detail 1.
  - `card`: a six-vertex, eight-triangle cushion.
  - `needle`: two five-vertex wedges per site at level 0, one wider wedge at level 1.
  - `frond`: a ten-vertex, sixteen-triangle folded blade at level 0, a six-vertex,
    eight-triangle blade at level 1.
- `grow.ts`: `growTree(species, speciesIndex, ringSeed, variant)`. One `Pcg32` stream from
  `deriveSeed(ringSeed, 'tree', speciesIndex, variant)`. Two growth habits: a central
  leader with whorls (`cone`, `column`, and `weeping` with needles) and a forking trunk
  (`round`, `umbrella`, `weeping` with fronds; an `umbrella` with two levels grows as a
  palm). Level 0 and level 1 share one set of buffers.
- `job.ts`: the `genTreeMesh` handler, found by the worker's `./**/job.ts` glob, returning
  `{ kind: 'treeMesh', data }` with the four buffers in the transfer list.
- `packages/worldgen/src/index.ts`: one added line exporting `growTree`.
- `packages/worldgen/golden/1-dev/tree-shapes.json`: fingerprints for variant 0 of each
  tree species, checked in Node and in Chromium.
- `packages/worldgen/workbench/tree.html`: WebGL2 workbench. Species, ring seed name,
  variant 0 to 3, level 0 or 1, wind preview from `attrs.y`, grid with a 2 m post, orbit
  and zoom. Query parameters (`?species=&variant=&lod=&seed=&wind=0`) reproduce a view.
- All sines, cosines, powers and square roots go through `@arcward/detmath`.
- Contracts come from `@arcward/core` (#80). A local mirror was used until #80 merged at
  `d5350c7`, then deleted.

Two things differ from the letter of the task file and are worth knowing:

- Crown shapes come from per-crown rules for where branches attach and which way they
  lean, not from clipping leaves to an envelope. Nothing keeps a crown symmetric.
- Random draws use `deriveSeed` and one `Pcg32` stream rather than `hash2`/`hash3`.

A proposed decision records what the mesh promises to `render-trees`:
`docs/decisions/2026-12-08-tree-mesh-conventions.md`.

## Review round 1

The automated review of `a5d9ba6` opened four threads. All four were right.

| Thread | What was wrong | What changed |
| --- | --- | --- |
| Level 1 frond winding | The level 1 frond's triangle table wound every face inward, so with back-face culling the far inside of each blade was drawn. | The level 1 frond uses the cushion's table, which is the same table reversed. |
| Dropped leaf site | When a branch's leaf sites did not divide by the batch size, a lone last site was skipped instead of merged. | Sites are split per branch first, and a one-site remainder joins the batch before it. |
| `trunkTaper` inverted | Tip radius was `base * (1 - trunkTaper * k)`, so a smaller taper gave a thicker tip, the opposite of `packages/content/src/types.ts`. | Tip radius is `base * trunkTaper` for the trunk and every branch level. Two branch kinds that ignored the taper now use it too. |
| Variant slider had no name | The `<output>` inside the label took the label's association. | The slider has an `id`, the label a `for`, and the slider an `aria-label`. |

Checking those fixes turned up three more problems in my own work, none of which the
tests or the review had caught:

1. **The winding was never tested.** The first version claimed every leaf wound outward,
   on no evidence. My first attempt at a test compared face normals with vertex normals,
   which proves nothing for leaves because their vertex normals are computed from the
   faces. The test now sums each leaf solid's signed volume, and compares each bark
   triangle with its analytic normal. Run against the old frond table it fails with
   `mirror-willow v0 LOD1 inward foliage hulls of 31: expected 31 to be +0`.
2. **Level 1 was setting the bounds.** The merged level 1 clusters are larger and reached
   past level 0, so `heightM` and `radiusM` described level 1. For `frost-larch` variant 0
   the full-detail foliage topped out at 7.15 m and reached 3.55 m from the trunk, inside
   a mesh reporting 7.91 m and 4.33 m. Level 0 now sets both bounds exactly and level 1
   vertices are held just inside that cylinder.
3. **Level 1 fronds lost half their leaf area.** `mirror-willow` kept 46% of its level 0
   leaf area. Level 1 fronds are now wider; the species keep 71% to 87% (table below).

Every tree's fingerprint changed, so `tree-shapes.json` was regenerated. Reason: the
taper fix changes every tube radius, and the bounds fix changes the scale of several
species.

## Measurements

Taken on an Apple M4 Pro, headless Chromium for the timings, Node 25 for the counts.

### Golden trees (ring seed `golden-worldgen-tree-shapes`, variant 0)

| Species | Crown, leaf | Level 0 triangles | Level 1 triangles | `heightM` | `radiusM` |
| --- | --- | ---: | ---: | ---: | ---: |
| `crimson-dome` | round, card | 2,717 | 598 | 28.43 | 18.75 |
| `ember-parasol` | umbrella, card | 2,352 | 432 | 15.49 | 10.40 |
| `frost-larch` | weeping, needle | 2,993 | 479 | 7.64 | 4.10 |
| `glacier-cone` | cone, needle | 4,102 | 626 | 11.69 | 6.25 |
| `mirror-willow` | weeping, frond | 2,650 | 345 | 11.13 | 8.10 |
| `orchid-spire` | column, card | 3,101 | 667 | 21.21 | 2.40 |
| `sunburst-crown` | round, card | 2,638 | 582 | 16.73 | 8.38 |
| `turquoise-frond` | umbrella, frond | 2,406 | 292 | 14.61 | 8.36 |

### Triangle limits (6,000 at level 0, 800 at level 1)

Branch counts are random, so one seed proves little. Over 1,000 ring seeds, 8 species and
4 variants (32,000 trees, `TREE_SEED_SWEEP=1000`), the most triangles were 4,600 at level
0 (`glacier-cone`) and 745 at level 1 (`orchid-spire`). The suite runs 48 seeds by
default. Nothing in the code caps the count: the margin at level 1 is 55 triangles, and a
new species with more branches per node could go over. The test would catch it.

### Level 1 against level 0 (ring seed `amber-hollow-trees`, variant 0)

"Leaf solids" counts closed leaf shapes; a needle site is two at level 0 and one at
level 1.

| Species | Leaf solids, level 0 to 1 | Bark triangles, level 0 to 1 | Leaf area kept |
| --- | --- | --- | ---: |
| `crimson-dome` | 211 to 43 | 898 to 215 | 76% |
| `ember-parasol` | 215 to 43 | 684 to 80 | 78% |
| `frost-larch` | 346 to 43 | 830 to 215 | 75% |
| `glacier-cone` | 494 to 58 | 1,415 to 350 | 71% |
| `mirror-willow` | 127 to 31 | 462 to 65 | 76% |
| `orchid-spire` | 255 to 60 | 1,100 to 260 | 79% |
| `sunburst-crown` | 207 to 43 | 853 to 215 | 79% |
| `turquoise-frond` | 126 to 34 | 390 to 20 | 87% |

Counted as leaf sites, level 1 has between 20% and 27% as many as level 0; the task asks
for about a quarter.

### Time to grow one variant (budget 20 ms)

`perf.browser.test.ts`, headless Chromium, from the `pnpm check` run at 12:31 UTC. The
test grows the first species' four variants untimed, then times each species' four
variants once and divides by four, so every species after the first includes its own
warm-up:

| Species | ms per variant |
| --- | ---: |
| `crimson-dome` | 0.749 |
| `ember-parasol` | 0.417 |
| `frost-larch` | 0.953 |
| `glacier-cone` | 0.945 |
| `mirror-willow` | 0.570 |
| `orchid-spire` | 0.565 |
| `sunburst-crown` | 0.446 |
| `turquoise-frond` | 0.386 |

Mean 0.629 ms; the slowest species averaged 0.953 ms. A run minutes earlier gave mean
0.541 ms and 0.920 ms. These are averages of four calls, not the slowest single call. The
test fails only at 200 ms (ten times the budget, `AGENTS.md` rule 9).

What this does not show:

- The budget is for a worker on a low-end laptop. This was the main thread of a test page
  on a fast desktop-class chip. Nothing was measured on slow hardware or inside the
  worldgen worker.
- A cold call is much slower than a warm one. The workbench showed 6.4 to 11.4 ms for the
  first tree grown in a new browser and 1.2 to 4.4 ms for the first call on later page
  loads. On a machine a few times slower, the first tree after a worker starts could pass
  20 ms.
- Step 3 of the task says "Bench in the package (`pnpm bench`)". There is no separate
  bench script. `@arcward/content` loads species with Vite's `import.meta.glob`, so a
  plain `node` script cannot import it, and `packages/worldgen/package.json` is outside
  this task. The timing lives in `perf.browser.test.ts`, as it does for terrain.

## Workbench screenshots

Headless Chromium, 1360 by 840, back-face culling on, wind off, ring seed
`amber-hollow-trees`, variant 0, no console or page errors. Captured after the review
fixes. The amber post is 2 m tall.

| Level 0 | |
| --- | --- |
| ![crimson-dome](2026-12-08-worldgen-tree-shapes/01-crimson-dome-lod0.png) | ![ember-parasol](2026-12-08-worldgen-tree-shapes/02-ember-parasol-lod0.png) |
| ![frost-larch](2026-12-08-worldgen-tree-shapes/03-frost-larch-lod0.png) | ![glacier-cone](2026-12-08-worldgen-tree-shapes/04-glacier-cone-lod0.png) |
| ![mirror-willow](2026-12-08-worldgen-tree-shapes/05-mirror-willow-lod0.png) | ![orchid-spire](2026-12-08-worldgen-tree-shapes/06-orchid-spire-lod0.png) |
| ![sunburst-crown](2026-12-08-worldgen-tree-shapes/07-sunburst-crown-lod0.png) | ![turquoise-frond](2026-12-08-worldgen-tree-shapes/08-turquoise-frond-lod0.png) |

| Level 1 | |
| --- | --- |
| ![crimson-dome level 1](2026-12-08-worldgen-tree-shapes/09-crimson-dome-lod1.png) | ![turquoise-frond level 1](2026-12-08-worldgen-tree-shapes/10-turquoise-frond-lod1.png) |
| ![mirror-willow level 1](2026-12-08-worldgen-tree-shapes/11-mirror-willow-lod1.png) | ![glacier-cone level 1](2026-12-08-worldgen-tree-shapes/12-glacier-cone-lod1.png) |

## What does not look right yet

These are judgements from the screenshots above, not test failures.

- `crimson-dome` variant 0 is lopsided: an 18.2 m reach on one side of a 29.8 m tree and,
  judging by the screenshot, roughly half that on the other. A "dome" should be more even.
- `frost-larch` has a lump of foliage at the foot of the trunk, where its lowest drooping
  branch meets the height below which leaves are flattened.
- `orchid-spire` reads as a pole with tufts rather than a continuous column.
- Level 1 looks coarse this close, most of all `glacier-cone` (bare branches with a few
  large diamonds) and `turquoise-frond` (broad paddles). Level 1 is for distance, and it
  has only been looked at in the workbench: there is no in-game switch between levels
  until `render-trees` (#85) lands, so nobody has seen whether the switch pops.

## Checks

- `pnpm check` passes on `829d413`, which has `main` `49cf21a` merged in: repo checks
  (layers, imports, determinism, task files, wgsl) and `typecheck`, `lint`, `test` for
  the affected packages, 9 of 9 tasks. `@arcward/worldgen`: 23 test files, 67 tests, Node
  and Chromium.
- The run before that one failed: Vitest could not connect to its Chromium session, so
  the 8 browser test files of `@arcward/worldgen` never started (no test failed). This is
  issue #354, several agents testing on one machine at once. The passing run was made
  while holding the swarm's machine lock.
- Golden fingerprints match between Node and Chromium.
- The shape tests cover, for all 8 species and 4 variants: identical buffers for identical
  inputs, distinct variants, index range, unit normals, height range, triangle limits,
  `attrs.y` 0 at the base, outward winding at both levels, level 1 inside level 0's
  bounds with at least 60% of its leaf area, the taper direction, and the remainder
  merge.

## Left unfinished

- The four look problems above.
- No measurement on a low-end laptop or inside a worker.
- Paul has not seen the proposed decision
  `docs/decisions/2026-12-08-tree-mesh-conventions.md`.
