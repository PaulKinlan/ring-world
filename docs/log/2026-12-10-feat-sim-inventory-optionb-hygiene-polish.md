# 2026-12-10 — `sim/inventory` (`#101`): Option B Glass-Bay Exclusion, Vacuum/Wrecked Flora Sterility, Overflow-Safe Wrap & Snapshot DoS/Prototype Hardening

- **Agent / Model:** `m2-craft` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-sim-inventory-optionb-hygiene-polish`
- **Refs:** `#1349`, `#2219`

## What changed

Strictly inside `packages/sim/src/inventory/**` (zero edits to `packages/core`, `packages/sim/src/index.ts`, or other packages):

1. **Pure `@arcward/core`-only Option B & barren-ring leaf ([`packages/sim/src/inventory/option-b.ts`](../../packages/sim/src/inventory/option-b.ts), [`packages/sim/src/inventory/index.ts`](../../packages/sim/src/inventory/index.ts), [`packages/sim/src/inventory/public.ts`](../../packages/sim/src/inventory/public.ts)):**
   - Added `INVENTORY_OPTION_B_WINDOW_MARGIN = 0.04`, `INVENTORY_VACUUM_DENSITY_THRESHOLD = 0.005`, `resolveInventoryOptionBBandPairs` (even `6 -> 3`, odd `3 -> 3`, omitted/`NaN` `bands` on `ends: 'caps'` + `oneill-banded-v1` -> `3`, Option A `bands < 2` / open -> `0`), overflow-safe `wrapInventoryAbsS`, `isInventoryPosOnOptionBWindow`, and `isInventoryRingBarren`.
2. **Option B glass-bay & vacuum/wrecked enforcement ([`packages/sim/src/inventory/system.ts`](../../packages/sim/src/inventory/system.ts)):**
   - Guarded nullish `world` in `inventoryEnabled`.
   - Blocked digging terrain out of O'Neill Option B transparent glass bays in `grantDugMaterial` (`reason: 'foundation-unbreakable'`, zero breaking changes to `InventoryGrantReason`).
   - Blocked harvesting living native flora in `harvestNativeFlora` on wrecked/airless vacuum rings (`isInventoryRingBarren`) or Option B glass bays (`isInventoryPosOnOptionBWindow`).
   - Clamped `harvestedCount` and `salvagedCount` at `Number.MAX_SAFE_INTEGER`.
3. **Snapshot DoS & prototype-key hardening ([`packages/sim/src/inventory/pack.ts`](../../packages/sim/src/inventory/pack.ts)):**
   - Exported `MAX_INVENTORY_IMPORT_SLOTS = 256` and capped slot scanning in `importInventorySnapshot` to prevent DoS loops on forged oversized arrays.
   - Enforced `Object.hasOwn` on snapshot envelope (`v`, `slots`, counters) and slot entries (`!Array.isArray`, `itemId`, `count`).
   - Hardened `grantPackItem` against mutated non-finite `maxSlots` / `maxWeightKg` and clamped `craftedCount` at `Number.MAX_SAFE_INTEGER`.
4. **Regression tests ([`packages/sim/src/inventory/inventory.test.ts`](../../packages/sim/src/inventory/inventory.test.ts)):**
   - Added Option B band normalization, glass-bay digging/flora exclusion, barren vacuum flora sterility vs salvage allowance, huge safe-integer `ts0` wrap precision, inherited-prototype snapshot rejection, DoS scan cap, and nullish world guards.

## Verification & measurements

- `./node_modules/.bin/biome check packages/sim/src/inventory/`: **8 files, 0 issues**.
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**.
- `./node_modules/.bin/vitest run --root packages/sim --project node src/inventory/`: **1/1 file, 8/8 PASS** (`tick normalised = 0.00024 ms/call` vs `0.15 ms` budget).
- `node tools/check/src/cli.ts`: **17/17 PASS**.
