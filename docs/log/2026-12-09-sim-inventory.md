# 2026-12-09 — `sim-inventory` (Wave M5-B, Issue `#1349`)

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Issue:** Closes `#1349` (`task`, `size-M`, Wave M5-B)
- **Branch:** `antigravity/feat-sim-inventory`

## Design Notes

- Follows `docs/design/10-digging-and-building.md`, `docs/design/27-survival.md`, and `docs/plan/2026-12-09-future-milestones.md` Section 5:
  - Strictly opt-in (`?flags=survival`), zero cost / dormant in Explore mode.
  - 16-slot / 36 kg bounded pack with deterministic item catalog (`terrain`, `flora`, `salvage`, `gear`, `ration`), foundation unbreakable exclusion (`0` yield), hand vs shelter recipes, atomic craft execution, S3a drop-bundle export, and OPFS-ready snapshot codec.
  - Standalone inside `packages/sim/src/inventory/**` with zero dependency on unmerged `#1336` (`survival` optional hook cleanly decoupled or tested directly).

## What changed

- `docs/tasks/sim-inventory.md` & `packages/sim/src/inventory/{types,catalog,pack,system,index,inventory.test}.ts` + additive alphabetical exports in `packages/sim/src/index.ts` (between `./fly/` and `./journal/`):
  - Deterministic catalog for dug terrain (`soil`, `sand`, `clay`, `stone`, `basalt`, explicitly `foundation -> null`), native flora (`reed-fibre`, `resin-wood`, `native-fruit`, `moss-kelp`), builders' salvage (`builder-alloy`, `conduit-cell`, `resonator-shard`), rations, and hand/shelter gear.
  - 16-slot / 36 kg bounded `InventoryPack` with atomic crafting rollback guards, consumption outcomes (`nutritionGain`, `hydrationGain`, `warmthGain`), S3a full drop-bundle export, and OPFS-ready snapshot codec.
  - Zero-allocation auto-discovered `order: 232` system (`dormant` without `?flags=survival`).

## Measurements & Checks

- `measureBudget` (`inventorySystem.tick`, 3,000 iters/round): **`0.00022 ms/call` (`220 ns/tick`)** normalised (`raw = 0.00022 ms`, `factor = 1.00`, budget `<= 0.15 ms`, CI `<= 10×` ceiling).
- `@arcward/sim` full Node suite (`--project node`): **`31/32` files (`270/271` tests) PASS** (`1` pre-existing skipped); `src/inventory/inventory.test.ts`: **`4/4` PASS** (`72 ms`).
- `pnpm exec biome check packages/sim/src/inventory packages/sim/src/index.ts`: `7` files, `0` errors / `0` warnings.
- `pnpm --filter @arcward/sim run typecheck` + `node tools/check/src/cli.ts` + `pnpm turbo run typecheck lint --affected` (`4/4` PASS) + `pnpm --filter @arcward/web build` (`460 ms`): PASS.
