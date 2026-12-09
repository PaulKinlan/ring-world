# 2026-12-09 — `ui-building` (Wave M4-C, #1383)

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Branch / PR:** `antigravity/feat-ui-building`
- **Issue:** Closes #1383 (Refs #1370 `sim-building`, #1366 `render-building`)
- **Task spec:** `docs/tasks/ui-building.md`

## What changed

- Added `docs/tasks/ui-building.md` defining Wave M4-C `packages/ui/src/panels/building/**` ownership, budgets, and definition of done.
- Implemented `packages/ui/src/panels/building/types.ts` (149 lines):
  - Layer-6 plain-data mirror aligned with `@render-trees`'s `sim-building` (`#1370`) contract: `BUILDING_FLAG = 'building'`, `BUILDING_HUD_EVENT`, `BUILDING_READY_EVENT`, `BUILDING_ACTION_EVENT`, `BUILDING_GRID_M = 2.0`, `BUILDING_STEP_H_M = 1.5`, `BUILDING_MAX_PARTS = 512`, `BUILDING_PART_KINDS` (`timber-beam`, `stone-wall`, `roof-slate`, `alloy-strut`, `shelter-beacon`), `BUILDING_PART_META`, `BuildingHudDetail`, `BuildingActionDetail`, `normalizeBuildingYawDeg`, and `normalizeBuildingHudDetail` with zero `@arcward/sim` imports.
- Implemented `packages/ui/src/panels/building/panel.ts` (415 lines):
  - Strictly dormant panel (`id: 'building'`, `area: 'bottom-left'`, `order: 69`): starts `host.hidden = true` with zero DOM children, zero `<style>` injection, and zero per-frame work until `BUILDING_HUD_EVENT` sets `active: true` (and `visible !== false`).
  - 5-part palette with non-colour structural labels, `Rot` (+90° snap), `Snap` (`2×1.5 m` vs `Free Place`), `Place` / `Remove`, enclosed shelter indicator (`Sheltered · W/R` vs `Open · W/R`), `.aw-ui button.aw-bld-*` specificity, `forced-colors: active`, `.aw-clean` suppression, `aria-live="polite"`, zero `innerHTML`, zero free-text inputs.
- Added additive alphabetical re-exports in `packages/ui/src/index.ts` strictly between `./panels/audio-captions/captions.ts` and `./panels/cairns/types.ts` (disjoint from `#1328`, `#1340`, `#1345`, and `#1360`).
- Added Node (`building.test.ts`, 56 lines) and Chromium (`building.browser.test.ts`, 179 lines) test suites.

## Measurements & Verification (`antigravity/feat-ui-building` on `origin/main`)

- `pnpm --filter @arcward/ui lint` (`biome check .`): **PASS** (`0` warnings/errors)
- `pnpm --filter @arcward/ui typecheck`: **PASS**
- `pnpm --filter @arcward/ui exec vitest run --project node`: **27/27 files (116/116 tests) PASS** (`484 ms`)
- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/web build`: **PASS** (`560` modules, `489 ms`)
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/building/building.browser.test.ts src/mount.browser.test.ts src/layout-overlap.browser.test.ts`: **3/3 files (28/28 tests) PASS (`6.87 s`)**:
  - `layout-overlap.browser.test.ts`: **4/4 PASS** (`68 ms`)
  - `building.browser.test.ts`: **2/2 PASS** (`450 ms`) — `measureBudget`: `dormant = 0.00003 ms` (budget `0.010 ms`), `active = 0.00115 ms` (budget `0.150 ms`)
  - `mount.browser.test.ts`: **22/22 PASS** (`4356 ms`) — `ui panel building: raw=0.0001 ms, norm=0.0001 ms/frame`
