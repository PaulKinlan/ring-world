# 2026-12-08 — M3 `worldgen-tree-of-life` (`#517`)

- **Tool / model:** Antigravity (`gemini-pro-next`, `@render-trees`)
- **Task spec:** [`docs/tasks/worldgen-tree-of-life.md`](../tasks/worldgen-tree-of-life.md) (merged via `PR #497` at `1eb19b5`, issue `#517`, M3 wave 9)
- **Branch:** `antigravity/worldgen-tree-of-life` (branched from `ae0d2ba`, merged through `origin/main` `d1f936b`)
- **Flag note (per `docs/tasks/README.md`):** This PR delivers a pure, deterministic worldgen library with no visible runtime effect on its own; M1's hand-written `plantSpecies` catalog, worker jobs, and golden fixtures are completely untouched. Exports `TREE_OF_LIFE_FLAG = 'tree-of-life'` for the follow-up integration PR that wires generated flora into placement/rendering behind `?flags=tree-of-life`.

## What changed

Strictly inside `packages/worldgen/src/life/tree-of-life/**` + additive re-exports in `packages/worldgen/src/index.ts`:

- [`packages/worldgen/src/life/tree-of-life/biosphere.ts`](../../packages/worldgen/src/life/tree-of-life/biosphere.ts): `TREE_OF_LIFE_FLAG`, `gravityHeightScale(gravityG)` (`(g / g0)^(-1/3)` via `dpow`, clamped to `[0.25, 4.0]`, throwing `RangeError` for non-finite or `<= 0` gravity), Rodrigues linear-RGB hue rotation (`dcos`/`dsin`/`dsqrt`), continuous star-spectrum pigment derivation from `spec.star.colorRGB` and `luminositySun` (no branching on open `ringClass`/`starClass` ids), condition diversity/dominance profiles, light-scheme `duskResponse`/`solarTracking`, `biosphere:strangeness` deterministic fallback (with optional `strangenessOverride` until `RingSpec.strangeness` lands in its own additive contract PR), and `'drifters'` kingdom threshold (`strangeness >= 0.7`, `lineageCount` in `[6, 20]`).
- [`packages/worldgen/src/life/tree-of-life/lineages.ts`](../../packages/worldgen/src/life/tree-of-life/lineages.ts): `deriveLineage(biosphere, index)` seeded strictly from `deriveSeed(biosphere.seed, 'lineage', index)` for order-independent clade lookup, rooted habitat split (`index = 0` guarantees terrestrial `'flora'`), acyclic ancestor links (`parentIndex === null || parentIndex < index`), depth strictly `< biosphere.treeDepth`, inherited creature metadata (`surface`, `symmetry`, `limbCount`, `gait`), and inherited/mutated `FloraBodyPlan`.
- [`packages/worldgen/src/life/tree-of-life/species.ts`](../../packages/worldgen/src/life/tree-of-life/species.ts): `deriveSpecies(biosphere, lineage, variantIndex, style?)` seeded strictly from `deriveSeed(lineage.seed, 'species', variantIndex, style?.id ?? 'base')`, ecological roles, normalized `climateAffinity`, empty `survival` placeholders (`{ edible: false, dangerous: false, drops: [] }`), safe ordered `sizeRangeM` clamping for all kingdoms, and `PlantSpecies` (`TreeSpecies | GroundcoverSpecies`) projection matching `packages/content/src/schemas/plant-species.json` bounds (omitting `shape` on groundcover).
- [`packages/worldgen/src/life/tree-of-life/assemblage.ts`](../../packages/worldgen/src/life/tree-of-life/assemblage.ts): `generateTreeOfLife(spec, opts?)` assembling the ring's biosphere, lineages, base species, and one terrestrial tree + groundcover specialist per province style (guaranteeing full coverage even for custom `opts.provinceStyles`), plus `provinceAssemblage(tree, style, provinceSeed)` mixing all 64 bits of `provinceSeed` (`seedHi`/`seedLo` unsigned 32-bit integers) to produce strictly positive, normalized abundances (`sum === 1`) skewed by `biosphere.dominanceSkew`.
- [`packages/worldgen/src/life/tree-of-life/index.ts`](../../packages/worldgen/src/life/tree-of-life/index.ts) and additive export block in [`packages/worldgen/src/index.ts`](../../packages/worldgen/src/index.ts).
- [`packages/worldgen/src/life/tree-of-life/tree-of-life.test.ts`](../../packages/worldgen/src/life/tree-of-life/tree-of-life.test.ts): 8 unit tests covering determinism and order-independent derivation across `small`/`orbital`/`great`, open custom `ringClass`/`starClass` invariance, Euler-buckling gravity scaling and invalid-input guards, red-vs-yellow star foliage darkening and green-share reduction (16 seeds), lineage forest acyclicity / `[6, 20]` count / `'drifters'` threshold / sibling colour clustering / cross-seed independence, full `PlantSpecies` bounds + province-style coverage + direct `growTree` finite mesh generation, normalized `provinceAssemblage` weights + higher Herfindahl concentration on `failing` vs `weathered` rings (16 seeds), distinct upper-32-bit `provinceSeed` hashing, committed golden fingerprints, and timing budget.

## Measurements

- `generateTreeOfLife` (`presets.orbital`, seed `42n`, 200 runs after 16-run warmup, Apple Silicon Node): **`p50 = 0.1782 ms`**, **`p95 = 0.2140 ms`** (budget: `< 2.0 ms` median; test fails only at `10x` = `20.0 ms` per `AGENTS.md` rule 9).
- Committed FNV-1a golden fingerprints:
  - `small-familiar` (`1n`, `weathered`, `1 g`, `strangeness = 0.20`): `d62accc5`
  - `orbital-lowg` (`2n`, `pristine`, `0.3 g`, `strangeness = 0.45`): `5e8d4848`
  - `great-failing-alien` (`3n`, `failing`, `1.5 g`, `strangeness = 0.85`): `2e8caf4d`

## Verification

- `npx biome check --write packages/worldgen/src/life/tree-of-life/ packages/worldgen/src/index.ts` — passed (7 files, 0 errors/warnings).
- `pnpm --filter @arcward/worldgen exec tsc --noEmit` — passed.
- `node tools/check/src/cli.ts` — passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/life/tree-of-life/tree-of-life.test.ts` — **8/8 passed** in `342 ms`.
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/index.test.ts src/life/placement/golden.test.ts src/life/shapes/golden.test.ts` — **3/3 passed** in `697 ms` (15/15 plant placement golden tiles & tree shape goldens bit-for-bit unchanged).

## Round-2 Copilot review fixes (`origin/main@d1f936b`)

- Merged `origin/main` `d1f936b` cleanly (auto-merged `packages/worldgen/src/index.ts` alongside `#458`, `0` conflicts).
- `PRRT_kwDOWKvz287BU-Rp` (`assemblage.ts`, `species.ts`): skipped any plant species whose `plant.provinceStyles` includes neither `style.id` nor `sanitizeSlug(style.id)` before scoring so assemblages never assign positive abundance to placement-incompatible flora (including base flora under custom `opts.provinceStyles`).
- `PRRT_kwDOWKvz287BU-Sm` (`assemblage.ts`): changed top-12 selection to reserve one slot for the highest-fit eligible representative of each distinct ecological role present (filling remaining slots by fit, then sorting descending by fit before dominance-skew weighting) so producers cannot crowd out available non-producer roles.
- Added regression test in `tree-of-life.test.ts` covering built-in and custom style flora compatibility plus a 15-producer / 2-consumer weathered-ring fixture (`9/9` pass in `525 ms`; `p50 = 0.1960 ms`, `p95 = 0.3038 ms`; golden fingerprints unchanged: `d62accc5`, `5e8d4848`, `2e8caf4d`).

## Notes

- Marked ready for review linking `Closes #517`.
- Note on determinism bug caught in tests-first run: passing 64-bit `bigint` `provinceSeed` directly into `deriveSeed` threw `RangeError` (`deriveSeed` accepts `number | string` safe-integer elements); fixed by splitting into unsigned 32-bit `seedHi` / `seedLo` components and covered with a high-bit regression test (`1n` vs `(1n << 40n) | 1n`).
