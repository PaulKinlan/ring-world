# 2026-12-09 — Fix `groundAndWaterAt`, `waterAt` & `placeFaunaCell` generator dispatch across pluggable world generators

- **Tool / Model:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-worldgen-water-fauna-generator-dispatch`
- **Scope:** `packages/worldgen/src/terrain/layers.ts`, `packages/worldgen/src/fauna/{place,generator-grounding.test}.ts` + this log file

## Problem found during deep worldgen generator audit
Following the discovery of floating sky forests on non-default pluggable world generators (`#2991`), auditing every caller of `evalBaseHeightNormalised` / `groundAndWaterAt` in `packages/worldgen/src/` uncovered two more generator-dispatch gaps:
1. **`packages/worldgen/src/terrain/layers.ts` (`groundAndWaterAt`)**: unlike `heightAt` and `materialAt`, `groundAndWaterAt` never called `resolveNonDefaultGenerator(ctx.spec)` and always evaluated canonical `ring-v1` terrain heights & carved rivers. Consequently, `createWater(ctx).waterAt(ts0, s, u)` reported phantom `ring-v1` oceans/rivers and wrong water depths on all non-default pluggable world generators (`desert-dunes-v1`, `volcanic-caldera-v1`, `glacial-icecap-v1`, `coral-atoll-v1`, `braided-delta-v1`, `karst-towers-v1`, `oneill-banded-v1`, etc.).
2. **`packages/worldgen/src/fauna/place.ts` (`placeFaunaCell`)**: always ran the `ring-v1`-only `fauna-place` WASM base-height kernel even when a non-default pluggable generator was active, placing land herds (`grazer`/`burrower`/`construct`) at `ring-v1` elevations (floating in the sky or buried underground) and allowing land/sea fauna on O'Neill Option B glass window strips (`materialIds.foundation`).

## Fix
- **`packages/worldgen/src/terrain/layers.ts`**: Dispatches `resolveNonDefaultGenerator(ctx.spec)` in `groundAndWaterAt`, returning `custom.heightAt(ctx, ts0, s, u)` and populating `WaterInfo` (`WATER_KIND_IDS.sea` + `waterLevelM` when `h < waterLevelM` AND `custom.materialAt(ctx, ts0, s, u, h) !== ctx.materialIds.foundation` so recessed `-8 m` O'Neill Option B structural glass strips remain dry; `WATER_KIND_IDS.none` + `NaN` otherwise, zero flow). Canonical `'ring-v1'` (`custom === null`) executes the exact original path unchanged.
- **`packages/worldgen/src/fauna/place.ts`**: Skips the `ring-v1` WASM batch when `resolveNonDefaultGenerator(ctx.spec) !== null` (falling through cleanly to generator-dispatched `groundAndWaterAt` + `heightAt`), and excludes `materialIds.foundation` (O'Neill Option B glass window strips) from `isDryLand`/`isDeepSea`/`isInlandWater` so only soaring aerial gliders traverse glass window strips.
- **`packages/worldgen/src/fauna/generator-grounding.test.ts`**: Pins exact `groundAndWaterAt`/`createWater` parity and bit-exact `hInst === Math.fround(heightAt(...))` land-herd grounding across all built-in pluggable generators, plus zero phantom sea water and zero land/sea fauna on O'Neill Option B glass window strips.

## Verification
- `node tools/check/src/cli.ts`: **16/16 checks PASS**.
- `./node_modules/.bin/biome check packages/worldgen/src/terrain/layers.ts packages/worldgen/src/fauna/`: **15 files, 0 issues**.
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**.
- `@arcward/worldgen` Node Vitest (`src/fauna/`, `src/terrain/`): **13/13 files, 57/57 PASS (`5.56 s`)**, including `fauna/golden.test.ts`, `terrain/golden.test.ts`, `fauna/wasm/wasm.test.ts`, `terrain/wasm.test.ts`, `terrain/wasm-scalar.test.ts`, and `fauna/generator-grounding.test.ts`.
