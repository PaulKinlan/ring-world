# 2026-12-09 worldgen-model-sites (#1110)

Tool: Claude Code (Opus 5.5), project thread "Place model sites in the world". PR #1133.

## What I did

- `packages/worldgen/src/models/sites.ts`: `modelSitesFor(ctx, key)`, plus
  `clusterChanceAt`, `settlementBeltAt` and the constants, exported from the package index.
  Design and numbers in proposed decision `2026-12-09-model-site-lattice`.
- Yaw follows the proposed decision `2026-12-09-model-placement-and-lod` (PR 1125), as
  planning asked on #114: 0 = nose along +s, positive toward +u, in [0, 2π). Material slots
  (PR 1128) are not touched by placement.
- `models/contract.ts` is a temporary mirror of `ModelSite`, `ModelSites`, `ModelKind` and
  `BUDGETS.modelSitesMs` from the contract PR #1089 (#1095). When it merges: delete the
  mirror and import from `@arcward/core`. The PR stays draft until then.
- Tests (`sites.test.ts`, node, about 14 s): determinism across fresh contexts, wrap along the
  ring, children at levels 4, 3, 2 and 0 hold exactly a level-5 tile's sites and a level-7
  tile holds exactly its 16 cells, every site in bounds with valid fields, no site in water
  or below sea or over 25 degrees (checked independently with `createWater` and `heightAt`),
  spacing and cluster size, sparse on every preset and condition, condition ordering, belts
  concentrate failing and wrecked rings, nothing past the rim, bad levels refused.
- `perf.browser.test.ts`: Chromium timing with `measureBudget`.

## Measurements

Chromium (this cloud container, headless), `measureBudget`, wrecked condition (densest),
populated 256 m tiles only:

| Preset | ms per tile | Budget |
| --- | --- | --- |
| great | 0.038 | 1 ms |
| orbital | 0.036 | 1 ms |
| small | 0.027 | 1 ms |
| bishop | 0.035 | 1 ms |

Density, sites per 2 km cell over 3,200 sampled cells near the centre line (node):
great pristine 0.018, weathered 0.06, failing 0.25, wrecked 0.36; small wrecked 0.69.

## Learned

- The tuned preset's middle 32 km is almost all water (1,950 of 2,000 samples), so it gets
  nearly no sites. That is the terrain, not placement.
- Vitest hides `console.log` here; pass `--silent=false` to see the perf lines.

## Left

- Swap the mirror for `@arcward/core` once #1089 merges.
- A worker job kind, loading and drawing, and flattening ground are other tasks.
