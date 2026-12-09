# 2026-12-09 — `ui-inventory` (Wave M5-B, #1350)

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Branch / PR:** `antigravity/feat-ui-inventory`
- **Issue:** Closes #1350
- **Task spec:** `docs/tasks/ui-inventory.md`

## What changed

- Added `docs/tasks/ui-inventory.md` defining Wave M5-B `packages/ui/src/panels/inventory/**` ownership, budgets, and definition of done.
- Implemented `packages/ui/src/panels/inventory/types.ts`:
  - Layer-6 plain-data mirror of `@render-trees`'s `sim-inventory` (`#1349`) contract: `INVENTORY_FLAG = 'survival'`, `INVENTORY_HUD_EVENT`, `INVENTORY_READY_EVENT`, `INVENTORY_ACTION_EVENT`, `InventoryItemKind` (`terrain`, `flora`, `salvage`, `gear`, `ration`), `InventorySlot`, `InventoryRecipeStatus`, `InventoryHudDetail`, `InventoryActionDetail`, `formatWeightKg`, `formatLoadBadge`, and `normalizeInventoryHudDetail` with zero `@arcward/sim` imports and zero duplicate `SIM_SURVIVAL_FLAG` re-export conflicts.
- Implemented `packages/ui/src/panels/inventory/panel.ts`:
  - Strictly dormant panel (`id: 'inventory'`, `area: 'bottom-left'`, `order: 67`): starts `host.hidden = true` with zero DOM children, zero `<style>` injection, and zero per-frame work until `INVENTORY_HUD_EVENT` activates it (`active: true` and `visible !== false`).
  - Compact pill launcher (`Pack · usedSlots/maxSlots · kg · OK|HEAVY|FULL`) opening an accessible `<dialog>` with bounded pack weight bar + non-colour load badge, category filter tabs (`All`, `Materials & Gear`, `Flora, Salvage & Rations`), slot tiles, `Consume` / `Drop 1` / `Clear Overload` actions, and `Hand`/`Shelter` crafting recipes.
  - `.aw-ui button.aw-inv-*` specificity, `forced-colors: active`, `.aw-clean` suppression, `aria-live="polite"`, Escape focus restore, zero `innerHTML`, zero free-text inputs.
- Added additive alphabetical re-exports in `packages/ui/src/index.ts` strictly between `./panels/field-journal/types.ts` and `./panels/presence/types.ts` (disjoint from `#1314`, `#1328`, `#1340`, and `#1345`).
- Added Node (`inventory.test.ts`) and Chromium (`inventory.browser.test.ts`) test suites.

## Measurements & Verification (`antigravity/feat-ui-inventory` on `origin/main`)

- `pnpm --filter @arcward/ui lint` (`biome check .`, 130 files): **PASS** (`0` issues)
- `pnpm --filter @arcward/ui typecheck`: **PASS**
- `pnpm --filter @arcward/ui exec vitest run --project node`: **26/26 files (114/114 tests) PASS** (`1.72 s`)
- `node tools/check/src/cli.ts`: **PASS** (layers, imports, determinism, task files, wgsl, lockfile, decisions)
- `pnpm --filter @arcward/web build`: **PASS** (`546` modules, `468 ms`)
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/inventory/inventory.browser.test.ts src/mount.browser.test.ts src/layout-overlap.browser.test.ts`: **3/3 files (28/28 tests) PASS (`5.33 s`)**:
  - `layout-overlap.browser.test.ts`: **4/4 PASS** (`44 ms`)
  - `inventory.browser.test.ts`: **2/2 PASS** (`501 ms`) — `measureBudget`: `dormant = 0.00005 ms` (budget `0.010 ms`), `active = 0.01338 ms` (budget `0.150 ms`)
  - `mount.browser.test.ts`: **22/22 PASS** (`4161 ms`) — `ui panel inventory: raw=0.0001 ms, norm=0.0001 ms/frame`
