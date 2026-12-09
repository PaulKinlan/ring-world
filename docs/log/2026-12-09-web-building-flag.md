# 2026-12-09 — `web-building-flag` (`#1382`, Wave M4-C, `?flags=building`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/feat-web-building`
- **Issue:** `#1382` (staged behind `?flags=building` alongside `#1370` `sim-building`, `#1366` `render-building`, and `#1383` `ui-building`)

## What was built

- Authored task specification [docs/tasks/web-building-flag.md](../tasks/web-building-flag.md).
- Implemented lazy `?flags=building` modular construction runtime under `apps/web/src/flags/building.ts` and `apps/web/src/building/**`:
  - `flags/building.ts`: auto-discovered `FeatureFlag` (`BUILDING_FLAG = 'building'`, `task: 'web-building-flag'`) dynamically importing `../building/boot.ts` inside `apply(app)` (`0` bytes in default entry bundle).
  - `building/types.ts`: mirrors `sim-building` (`#1370`) `BUILDING_PART_KINDS`, `BUILDING_PART_KIND_ID`, `BUILDING_MAX_PARTS = 512`, `BUILDING_GRID_M = 2.0`, `BUILDING_STEP_H_M = 1.5`, preallocated `BuildingPartInstanceBuffer`, and `ui-building` (`#1383`) exact `BUILDING_HUD_EVENT`/`BUILDING_READY_EVENT`/`BUILDING_ACTION_EVENT` (`selectedPart`, `yawDeg`, `validPlacement`, `placementReason`, `statusMessage`, `remove-nearest`) + `BUILDING_RENDER_EVENT` until upstream M4-C PRs merge onto `main`.
  - `building/store.ts`: fail-safe per-ring persistent `localStorage` & deterministic in-memory building part store with schema/bounds validation.
  - `building/boot.ts`: `snapBuildingPos` wrapping seamlessly across `s = 0` (`2.0 m` / `1.5 m`), `attachBuildingBridge` detecting enclosed shelter state, packing zero-allocation SoA `BuildingPartInstanceBuffer`, synchronizing on `app.onRingChange`, supporting `remove-nearest` distance lookup (`deltaPosS`), guarding `Shift+B` safely (`shouldIgnoreBuildingHotkey` avoiding `KeyB` collision and guarding inputs, `dialog[open]`, and `.aw-clean`), and logging transition-only `obs.event` metrics.
  - TDD test suites `apps/web/src/flags/building.test.ts` and `apps/web/src/building/boot.test.ts`.

## Measurements

Captured on `antigravity/feat-web-building` (aligned 100% with `#1370` & `#1383`) via `@arcward/perfkit` `measureBudget`:

- `packNow(512)` (packing full 512-part `BuildingPartInstanceBuffer` SoA): **`0.0157 ms/call`** normalised (`raw = 0.0157 ms/call`, `factor = 1.00`, budget `< 0.25 ms`, CI 10x limit `< 2.5 ms`).

## Checks verified

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/web typecheck` & `lint`: PASS (`0` errors, `252/252` files `0` warnings)
- `pnpm --filter @arcward/web exec vitest run src/flags/building.test.ts src/building/boot.test.ts`: **`2/2` files, `7/7` tests PASS**
- `pnpm --filter @arcward/web exec vitest run --project node`: PASS (`all suites green`)
- `pnpm -s turbo run typecheck lint --affected`: PASS
- `pnpm --filter @arcward/web build`: PASS (`451 ms`; lazy chunk split)
