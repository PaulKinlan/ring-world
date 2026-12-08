# What a generated tree mesh promises to whoever draws it

- Status: proposed
- Date: 2026-12-08
- Decided by: `[antigravity fable-5.2-xhigh]` while building `worldgen-tree-shapes` (#82, PR #305). Needs Paul's acceptance.

## Context

`TreeMesh` (`packages/core/src/plants.ts`) fixes the buffers, but not what is in them:
whether leaves are flat two-sided cards or solids, which way triangles wind, which level
of detail the bounds describe, or how a tree's seed is derived. `render-trees` (#85) draws
these meshes and frames impostors from their bounds, so it needs the answers.

## Decision

1. **Leaves are small closed solids.** `TreeMesh` carries no texture coordinates, so a
   flat card cannot be cut out by a texture. A "card" is a six-vertex cushion, a needle
   spray is one or two wedges, a frond is a folded blade.
2. **Every triangle winds counter-clockwise seen from outside**, bark and leaf, at both
   levels of detail. Back-face culling may stay on; nothing needs two-sided drawing.
3. **Level of detail 0 alone sets `heightM` and `radiusM`.** Its highest vertex is at
   exactly `heightM` and its farthest vertex from the trunk axis is at `radiusM`. Level 1
   vertices are held just inside that cylinder.
4. **Level 1 keeps at least 60% of level 0's leaf area** (71% to 87% for variant 0 of
   the eight species today), so a tree does not thin out when it switches.
5. **`trunkTaper` is the tip-to-base radius ratio of every tube**, trunk and branch
   alike, as `packages/content/src/types.ts` says: smaller tapers faster.
6. **One seed per tree:** `deriveSeed(ringSeed, 'tree', speciesIndex, variant)` drives a
   single `Pcg32` stream. Changing the derivation, the order of draws, or any growth
   constant changes every tree on every ring, so it needs a golden update with a reason.

Points 2 to 5 are held by tests in `packages/worldgen/src/life/shapes/grow.test.ts`.

## Consequences

- `render-trees` can cull back faces and can use `heightM` and `radiusM` as one bounding
  cylinder for both levels of detail, for culling and for framing impostors.
- At level 1 a few merged clusters are flattened against that cylinder. The outline never
  grows at a distance; it can shrink slightly.
- A species' leaf look comes from geometry and colour only, until the contract gains
  texture coordinates. That would be a `contract` change and a new decision.
- The first version of this code broke points 2, 3 and 5 without any test noticing
  (`docs/log/2026-12-08-worldgen-tree-shapes.md`, "Review round 1").

## Options for Paul

- **A. Accept as built (recommended).** Nothing changes; `render-trees` builds on the six
  points above. Recommended because it needs no contract change and is already tested.
- **B. Flat two-sided leaf cards instead.** Closer to the usual game look with leaf
  textures, but needs texture coordinates added to `TreeMesh` (a `contract` pull
  request), culling off for leaves, and new goldens.
- **C. Ask me later.** Work carries on with A; changing later costs a golden update.
