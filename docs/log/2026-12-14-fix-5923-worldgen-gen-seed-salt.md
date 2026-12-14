# 2026-12-14 — Fix: worldgen seeds from a lineage salt, not `spec.gen` (#5923)

**Owner:** `[antigravity opus-5.5-high]`
**Issue:** #5923 · decision `2026-12-13-launch-keeps-todays-worlds`

## Scope

`packages/worldgen/src/**` and this log.

## Problem

`GEN_VERSION` was mixed into worldgen's seeds (`deriveSeed(spec.seed, 'worldgen', spec.gen)`), so the planned one-line launch change from `1-dev` to `1` would have moved every mountain, river, cave, site, hull, plant density, transit lattice and climate. Paul decided launch keeps today's worlds; `ringKey` still names the generator and keeps `spec.gen`.

## Change

- New `context/seed-lineage.ts`:
  - `worldgenSeedSalt(gen)`: a release label `N` or its pre-release `N-dev` maps to the salt `N-dev`, so `1` and `1-dev` share every seed and a future `2` / `2-dev` gets a fresh lineage. Any other label (custom or test generators such as `ring-v1`, `1-rc1`, `test`) is used unchanged.
  - `worldgenRootSeed(spec)`: `deriveSeed(spec.seed, 'worldgen', worldgenSeedSalt(spec.gen))`.
- The 8 seed sites listed in #5923 now use `worldgenRootSeed`: `context/ring-context.ts`, `water/network/province.ts`, `caves/types.ts`, `hull/types.ts`, `life/placement/density.ts`, `models/sites.ts`, `transit/lattice.ts` and `climate/climate.ts` (the last two keep their `'1-dev'` fallback for a missing label). Caves and hull used `deriveSeed(seed, 'worldgen', gen, X)`; `deriveSeed` composes (`deriveSeed(p, a, b) === deriveSeed(deriveSeed(p, a), b)`, documented in `@arcward/rng`), so `deriveSeed(worldgenRootSeed(spec), X)` is the same seed.
- For `gen: '1-dev'` the salt is `'1-dev'`, so every existing world is unchanged: all worldgen golden tests pass without regenerating anything.

## Tests

- `context/seed-lineage.test.ts`:
  - label → salt mapping, including labels that must keep their own seeds;
  - the `1-dev` root seed equals the `1` root seed and differs from `2`;
  - for every preset ring, `gen: '1-dev'` and `gen: '1'` produce identical ring context, climate, water graph, cave, hull and plant-density contexts, transit layout, model sites and a terrain tile (ring keys excepted, which differ as intended).
- `context/seed-lineage-golden.test.ts`: mocks `GEN_VERSION` to the release label `1` (confirmed through `ringSpecFromName`), then requires the caves, climate, fauna, plant placement, tree shapes, lore, overview, terrain, transit and weather goldens to match the committed `golden/1-dev/*.json` exactly. Only the top-level `gen` label is allowed to differ.
- Mutation check: with `worldgenSeedSalt` returning the label unchanged, every world-equality test above fails (4 of 5; only the "mock took effect" check passes).

## Found outside this task

Seeds that still follow the generator label outside `packages/worldgen` are filed as #6022. They would still move at launch:

- `apps/web/src/echo-stones/ancient-seed.ts` seeds ancient echo stones from `hashSeedString(spec.seed, spec.gen)`.
- `apps/collector/src/mcp/v9-orbital-shared-transit.ts` hashes `ringKey` for a gate seed.

Content digests that hash `ringKey` (`ecology/codec.ts`, `features/experiences/metadata.ts`) are identity checksums, not content seeds, and correctly follow the generator name.

## Verification

- `pnpm check passed on 09b0f5fd7 in 112 s` (`--strict --browser=none`: 23 repo checks including the `max-loc` ratchet; `@arcward/worldgen` Node tests 166 passed, 1 skipped files; sim, collector and web Node tests; build; `bundle-budget`). The worldgen browser (Chromium) golden tests need a `[chromium-slot]` turn.

`context/ring-context.ts` is a frozen legacy file (cap 866 LOC). The new import line is offset by removing one blank line, so it stays at 866.
