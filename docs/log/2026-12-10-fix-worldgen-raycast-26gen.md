# Log: Fix `raycastGround` Non-Default WorldGenerator Dispatch (`26/26` Worlds)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/fix-worldgen-raycast-26gen`

## Summary
Fixed a live defect in `packages/worldgen/src/terrain/raycast.ts` where `raycastGround` evaluated `evalHeightNormalised(ctx, ts0, s, u, TERRAIN_OCTAVES)` directly (canonical `'ring-v1'` only) instead of dispatching through `resolveNonDefaultGenerator(ctx.spec)`.

- On all 25 non-default world generators (including O'Neill Option B `oneill-banded-v1`, `oneill-habitat-v1`, `bioluminescent-fjords-v1`, `redwood-calderas-v1`, `fist-of-god-v1`, etc.), `raycastGround` previously intersected phantom `'ring-v1'` elevations while returning `materialAt` from the active custom generator.
- Resolved `const custom = resolveNonDefaultGenerator(ctx.spec)` once per `raycastGround` call (zero per-step dispatch overhead on canonical `'ring-v1'`, keeping `'ring-v1'` 100% bit-exact), routed `clearanceAtT` to `custom.heightAt` when non-null, and raised `skyCeilingM` conservatively (`Math.max(ctx.maxPossibleHeightM, 8000)`) on custom generators so tall custom peaks never skip.
- Added a full `26/26` generator test + O'Neill Option B glass bay & slanted brute-force comparison in `packages/worldgen/src/terrain/raycast.test.ts`.

## Verification
- `./node_modules/.bin/biome check packages/worldgen/src/terrain/raycast.ts packages/worldgen/src/terrain/raycast.test.ts`: **2 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run packages/worldgen/src/terrain/raycast.test.ts packages/worldgen/src/terrain/golden.test.ts`: **2/2 files, ALL PASS**
