# 2026-12-09 — `#2219` Live `WorldGenerator` Dispatch Across `@arcward/worldgen` Entrypoints

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-worldgen-live-generator-dispatch`
- **Issue:** Refs `#2219` (fixing live Apple Metal 3 Bug 2 caught by `@visual-qa` `#3198`)

## Summary
Wired live `WorldGenerator` dispatch into `@arcward/worldgen`'s canonical entrypoints (`generateTile`, `generateOverview`, `groundFor`, `heightAt`, `materialAt`, `sampleCoarse`) so O'Neill Cylinders (`oneill-habitat-v1`, `oneill-banded-v1`) and any future/custom pluggable generators run live in-browser instead of falling back to `ring-v1`'s `2.8 km` Ringworld mountains:

1. **`packages/worldgen/src/generators/dispatch.ts` (new, 100% file-disjoint from PR `#2487`):**
   - `resolveNonDefaultGenerator(spec)`: returns `null` in a single branch for all open rings with omitted or `'ring-v1'` generator (100% bit-exact zero-overhead invariance on all `/r/` rings and goldens).
   - Automatically dispatches any explicit registered `spec.generator` (`oneill-habitat-v1`, `oneill-banded-v1`, `archipelago-v1`, `canyon-rift-v1`, or custom `registerWorldGenerator`).
   - Auto-selects `'oneill-banded-v1'` (when `bands >= 2` and registered) or `'oneill-habitat-v1'` for closed cylinders (`ends === 'caps'`) whose `generator` is omitted, while respecting explicit `generator: 'ring-v1'`.
2. **Non-dispatching `ring-v1` internals (`terrain/tile.ts`, `overview/overview.ts`, `terrain/ground.ts`, `terrain/layers.ts`, `generators/ring-v1.ts`):**
   - Split non-dispatching `generateRingV1Tile`, `generateRingV1Overview`, `ringV1GroundFor`, `ringV1HeightAt`, `ringV1MaterialAt`, `ringV1SampleCoarse` and pointed `ringV1Generator` at them so explicit `ringV1Generator.*` calls never recurse.
   - Public `generateTile`, `generateOverview`, `groundFor`, `heightAt`, `materialAt`, `sampleCoarse` dispatch cleanly through `resolveNonDefaultGenerator(ctx.spec)`.
3. **`packages/worldgen/src/generators/dispatch.test.ts`:**
   - Pins bit-exact open-ring invariance, live Island Three (`C = 20,480 m`) & Rama dispatch across all LOD levels `0..12` (never throwing on `C = 20,480 m`, elevations strictly `< 0.25 * R`), omitted-generator cylinder auto-selection, custom registered `WorldGenerator` dispatch across all 6 entrypoints, and zero recursion when calling `ringV1Generator` on a custom spec.

## Verification
- `node tools/check/src/cli.ts`: **PASS** (`14/14` repo checks including `layers`, `imports`, `determinism`, `exports`).
- `biome check`: **PASS** (`0` errors, `0` warnings).
- `tsc -p packages/worldgen/tsconfig.json --noEmit`: **PASS** (`0` errors).
- `@arcward/worldgen` Node Vitest (`src/generators`, `src/terrain/{ground,golden,wasm}`, `src/overview/{overview,golden}`, `src/index`): **8/8 files, 28/28 tests PASS** (`14.81 s`, all terrain/overview/WASM goldens bit-exact!).
