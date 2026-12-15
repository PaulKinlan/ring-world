# 2026-12-15 — Wire per-ring `FloraGrammar` into `genTreeMesh` for non-canonical rings (`#6341`)

- **Tool:** `[antigravity worldgen-terrain]`
- **Branch:** `antigravity/feat-6341-wire-flora-grammar-treemesh`
- **Issue:** `Closes #6341`
- **PR:** `#6345`

## Changes

1. **`packages/worldgen/src/life/shapes/job.ts`**:
   - Added `getRingFloraGrammars(ctx)` and `floraGrammarForTreeSpecies(ctx, speciesIndex)` with a `WeakMap<RingContext, RingFloraGrammars>` fast-path and bounded `16`-entry LRU keyed on `(ringKey, seed, name, starClass, gravityG, oceanFraction)`.
   - Keeps canonical `amber-hollow` (`CANONICAL_TERRESTRIAL_RING_NAME = 'amber-hollow'`) on terrestrial defaults (`floraGrammarForTreeSpecies` returns `undefined`), preserving all `7` canonical reference views and `golden/1-dev/tree-shapes.json` hashes at `0.00%` delta.
   - For all non-canonical procedural rings, derives `Biosphere` via `generateBiosphere(ctx.spec)` and terrestrial/wall flora lineages via `deriveAllLineages(biosphere)` once per ring, builds `FloraGrammar[]` via `deriveFloraGrammar(...)`, maps contiguous tree-species slots cleanly (`TREE_SLOT_BY_SPECIES_INDEX`), and passes the resolved `FloraGrammar` into `growTree(species, job.species, ctx.spec.seed, job.variant, grammar)`.
2. **`packages/worldgen/src/life/shapes/grow.test.ts`**:
   - Verified `genTreeMesh` keeps `amber-hollow` bit-identical to terrestrial `growTree(...)` across all `8` tree species, deterministically wires ring-seeded `FloraGrammar` alien canopies on procedural rings (`tree-job-test`, `crimson-drift`, `ranlel-vospe-donpos`), reuses the cached `RingFloraGrammars` entry across species/variants and cloned contexts, and invalidates cleanly when stellar metadata changes.

## Verification

- **Stage 1 off-GPU checks (`67b8fc30c`):**
  - `pnpm --filter @arcward/worldgen exec vitest run --project node src/life/shapes/ src/life/tree-of-life/ src/life/placement/golden.test.ts`: `9/9` files, `53/53` tests passed.
  - `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`: passed in `144 s` (`repo checks` `8.4 s`, `17/17` tasks, `@arcward/worldgen:test:node` `176 passed | 1 skipped (177)` / `981 passed | 1 skipped (982)`, `bundle-budget` passed); Part-1 off-GPU audit PASS (`#16057`).
- **Stage 2 full checks (`origin/main@c3d02ccec` merged):** `pnpm check --strict` and `@arcward/tool-bench test:browser` run on final head commit (receipts posted on PR `#6345`).
