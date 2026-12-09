# 2026-12-09 — Fix sim/inventory dropPackSlot non-positive count guard, cross-ring reset, hudDetail.visible sync & count validation order (#1535)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Issue:** Closes #1535
- **Branch:** `antigravity/fix-1535-sim-inventory-guards`

## Summary

Fixed four concrete correctness bugs in `packages/sim/src/inventory/{pack.ts,system.ts}` with zero per-tick allocations:

1. **Explicit non-positive / non-finite `dropPackSlot` count guard (`pack.ts`):** Passing `count <= 0` or `NaN`/`Infinity` now returns `null` without mutating the stack instead of falling through to `slot.count` and dropping the entire stack. Omitting `count` (`undefined`) continues to drop the full stack.
2. **Cross-ring pack & shelter reset (`system.ts`):** Tracked `lastRing: RingSpec | null` on `InventoryRuntime` and added `syncRingState(rt, world)` so switching rings (`setRing(world, ringB)`) or clearing `world.ring` resets `slots`, `weightKg`, `harvestedCount`, `craftedCount`, `salvagedCount`, and `sheltered` (preserving ringless unit tests where `lastRing === null`).
3. **Clear `hudDetail.visible` when disabled (`system.ts`):** `system.tick` now clears both `rt.hudDetail.active = false` and `rt.hudDetail.visible = false` when `!inventoryEnabled(world)`.
4. **Consistent count validation order (`system.ts`):** `harvestNativeFlora` and `salvageBuildersRuins` now validate `active` and `Number.isFinite(count) && Math.trunc(count) > 0` before checking item `kind`, matching `grantDugMaterial` and `grantPackItem`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/sim run typecheck`: PASS
- `pnpm --filter @arcward/sim run lint`: PASS
- `pnpm --filter @arcward/sim exec vitest run --project node src/inventory/inventory.test.ts`: **1/1 file, 5/5 tests PASS** (`0.00020 ms/call` vs `0.15 ms` real budget)
