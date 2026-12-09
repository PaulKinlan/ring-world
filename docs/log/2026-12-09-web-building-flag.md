# 2026-12-09 — `web-building-flag` (`#1382`, Wave M4-C, `?flags=building`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/feat-web-building`
- **Issue:** `#1382` (wired directly to merged `#1370` `sim-building`, `#1366` `render-building`, and `#1383` `ui-building` on `origin/main`)

## What was built

- Authored task specification [docs/tasks/web-building-flag.md](../tasks/web-building-flag.md).
- Implemented lazy `?flags=building` modular construction runtime under `apps/web/src/flags/building.ts` and `apps/web/src/building/**`:
  - `flags/building.ts`: auto-discovered `FeatureFlag` (`BUILDING_FLAG = 'building'`, `task: 'web-building-flag'`) dynamically importing `../building/boot.ts` inside `apply(app)` (`0` bytes in default entry bundle).
  - `building/types.ts`: zero local mirrors — directly re-exports canonical `BUILDING_FLAG`, `BUILDING_GRID_M`, `BUILDING_MAX_PARTS`, `BUILDING_PART_KIND_ID`, `BUILDING_PART_KINDS`, `BUILDING_SHELTER_RADIUS_M`, `BUILDING_STEP_H_M`, `BuildingPartInstanceBuffer`, `BuildingPartKind`, `BuildingPartRecord`, `BuildingShelterEvaluation`, `BuildingStateSnapshot`, `createBuildingInstanceBuffer`, and `snapBuildingGridPos` from `@arcward/sim`, plus `BUILDING_ACTION_EVENT`, `BUILDING_HUD_EVENT`, `BUILDING_READY_EVENT`, `BuildingActionDetail`, `BuildingHudDetail`, and `normalizeBuildingYawDeg` from `@arcward/ui` (alongside local `BUILDING_RENDER_EVENT`).
  - `building/store.ts`: fail-safe per-ring persistent `localStorage` & deterministic in-memory `BuildingPartRecord` store with schema/bounds sanitization and legacy string-ID migration.
  - `building/boot.ts`: `snapBuildingPos` wrapping seamlessly across `s = 0` via `@arcward/sim` `snapBuildingGridPos` + width clamping, `attachBuildingBridge` detecting enclosed shelter state, packing preallocated `@arcward/sim` SoA `BuildingPartInstanceBuffer`, synchronizing on `app.onRingChange`, supporting `remove-nearest` distance lookup (`deltaPosS`), guarding `Shift+B` safely (`shouldIgnoreBuildingHotkey` avoiding `KeyB` collision and guarding inputs, `dialog[open]`, and `.aw-clean`), and logging transition-only `obs.event` metrics.
  - TDD test suites `apps/web/src/flags/building.test.ts` and `apps/web/src/building/boot.test.ts`.

## Measurements

Captured after final workspace integration on `antigravity/feat-web-building` via `@arcward/perfkit` `measureBudget`:

- `packNow(512)` (packing full 512-part `BuildingPartInstanceBuffer` SoA): **`0.0209 ms/call`** normalised (`raw = 0.0209 ms/call`, `factor = 1.00`, budget `< 0.25 ms`, CI 10x limit `< 2.5 ms`).

## Checks verified

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/web typecheck` & `lint`: PASS (`0` errors, `261/261` files `0` warnings)
- `pnpm --filter @arcward/web exec vitest run src/flags/building.test.ts src/building/boot.test.ts`: **`2/2` files, `7/7` tests PASS**
- `pnpm --filter @arcward/web exec vitest run --project node`: **`74/74` files, `352/352` tests PASS** (`12.68 s`)
- `pnpm -s turbo run typecheck lint --affected`: PASS
- `pnpm --filter @arcward/web build`: PASS (`757 ms`; lazy chunk split)
