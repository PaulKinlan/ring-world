# 2026-12-09 — Fix #1747: `sim/inventory` non-string materialName, dormant zero-alloc, disabled ring-switch HUD & craft weight guards

**Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
**Issue:** #1747
**Branch:** `antigravity/fix-1747-sim-inventory-guards`

## What changed
- **`packages/sim/src/inventory/catalog.ts`**:
  - Guarded `typeof materialName !== 'string'` in `resolveDugMaterialItemId()` before calling `.trim().toLowerCase()`.
- **`packages/sim/src/inventory/pack.ts`**:
  - Added `clampSafeCount()` bounding `grantPackItem()` `requested` and `importInventorySnapshot()` counters (`harvestedCount`, `craftedCount`, `salvagedCount`) to `[0, Number.MAX_SAFE_INTEGER]`, and called `recomputePackWeight(pack)` after snapshot import.
  - Called `recomputePackWeight(pack)` upfront in `craftPackRecipe()` and computed `projectedWeight = roundKg(Math.max(0, pack.weightKg - consumedWeight)) + outDef.unitWeightKg * recipe.outputCount` to match `grantPackItem()`'s exact post-removal weight limit (preventing inputs from being destroyed if `roundKg` rounded down past `maxWeightKg`).
- **`packages/sim/src/inventory/system.ts`**:
  - Checked `!inventoryEnabled(world)` *before* `getOrCreateRuntime(world)` across all 7 mutators (`grantDugMaterial`, `harvestNativeFlora`, `salvageBuildersRuins`, `craftInventoryRecipe`, `consumeInventoryItem`, `dropInventorySlot`, `dropAllInventoryAt`) so dormant explore-mode worlds never allocate `InventoryRuntime`/`InventoryPack`.
  - Guarded `typeof materialName === 'string'` in `grantDugMaterial()`.
  - Returned `boolean` from `syncRingState()` so disabled `inventory.tick()` syncs `hudDetail` on cross-ring switches instead of leaving stale old-ring slots/counters.
- **`packages/sim/src/inventory/inventory.test.ts`**:
  - Added regression tests covering all four scenarios (`#1747`).

## Verification & measurements
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/sim exec tsc --noEmit`: PASS.
- `biome check packages/sim`: PASS (`187` files, `0` issues).
- `pnpm --filter @arcward/sim exec vitest run --project node src/inventory/inventory.test.ts`: **1/1 file, 6/6 tests PASS** (`75 ms`; `tick normalised=0.00022 ms/call` vs `0.15 ms` budget).
