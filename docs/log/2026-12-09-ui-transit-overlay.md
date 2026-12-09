# 2026-12-09 — `ui-transit-overlay` (Wave M4-A, #1322)

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Branch / PR:** `antigravity/feat-ui-transit-overlay`
- **Issue:** Closes #1322 (Refs #1262 `worldgen-transit`, #1303 `sim-transit`)
- **Task spec:** `docs/tasks/ui-transit-overlay.md`

## What changed

- Added `docs/tasks/ui-transit-overlay.md` defining Wave M4-A `packages/ui/src/panels/transit-ride/**` ownership, budgets, WCAG flash limit, and definition of done.
- Implemented `packages/ui/src/panels/transit-ride/types.ts` (308 lines):
  - Layer-6 plain-data contracts matching `worldgen-transit` and `sim-transit` (`TRANSIT_UI_FLAG`, `TRANSIT_RIDE_EVENT`, `TRANSIT_RIDE_READY_EVENT`, `TRANSIT_RIDE_ACTION_EVENT`, `UiTransitStation`, `UiTransitRoutePreview`, `UiTransitActiveRide`, `TransitRidePanelDetail`, `TransitRideActionDetail`) with zero `@arcward/worldgen` or `@arcward/sim` imports.
  - WCAG 2.2 AA shadow-square flicker clamping (`WCAG_MAX_SHADOW_FLICKER_HZ = 2.5` < `3 Hz`, zeroed when `reducedMotion: true`) via `clampShadowFlickerHz`, unit formatters (`formatTransitDistanceKm`, `formatTransitDurationS`), and defensive `normalizeTransitRideDetail`.
- Implemented `packages/ui/src/panels/transit-ride/svg.ts` (97 lines):
  - Deterministic zero-`innerHTML` `<svg>` route schematic differentiating `intact` (solid), `degraded` (dashed `5 4`), and `broken` (short-dashed `2 5`) segment states plus rim-terminal arch curve and spinward/anti-spinward direction arrow.
- Implemented `packages/ui/src/panels/transit-ride/panel.ts` (901 lines):
  - Strictly dormant panel (`id: 'transit-ride'`, `area: 'bottom-left'`, `order: 72`): starts `host.hidden = true` with zero DOM children, zero `<style>` injection, and zero per-frame work until `TRANSIT_RIDE_EVENT` sets `active: true`.
  - Under-floor tube & rim-terminal selector `<dialog>` (`All Stations`, `Unlocked`, `Rim & Hubs` filter tabs), SVG route preview, repair/board buttons, live compressed-ride HUD card (`phase`, `0.00 g · Weightless` rim indicator, progressbar, ETA, shadow-square flicker gauge), `.aw-ui button.aw-transit-*` specificity, `.aw-clean`, `forced-colors: active`, `prefers-reduced-motion`, Escape focus restore, and zero free-text inputs.
- Added additive alphabetical re-exports in `packages/ui/src/index.ts` strictly between `./panels/thermals/types.ts` and `./panels/world-markings/types.ts` (disjoint from `#1314`).
- Added Node (`transit-ride.test.ts`, 89 lines) and Chromium (`transit-ride.browser.test.ts`, 296 lines) tests.

## Measurements & Verification (`antigravity/feat-ui-transit-overlay` on `origin/main@f7f59a47`)

- `pnpm --filter @arcward/ui lint` (`biome check .`, 131 files): **PASS** (`0` issues)
- `pnpm --filter @arcward/ui typecheck`: **PASS**
- `pnpm --filter @arcward/ui exec vitest run --project node`: **26/26 files (114/114 tests) PASS** (`385 ms`)
- `node tools/check/src/cli.ts`: **PASS** (layers, imports, determinism, task files, wgsl, lockfile, decisions)
- `pnpm --filter @arcward/web build`: **PASS** (`527` modules, `474 ms`)
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/transit-ride/transit-ride.browser.test.ts src/mount.browser.test.ts src/layout-overlap.browser.test.ts`: **3/3 files (27/27 tests) PASS (`5.67 s`)**:
  - `layout-overlap.browser.test.ts`: **3/3 PASS** (`39 ms`)
  - `transit-ride.browser.test.ts`: **2/2 PASS** (`527 ms`) — `measureBudget`: `dormant = 0.00005 ms` (budget `0.010 ms`), `active = 0.02227 ms` (budget `0.150 ms`)
  - `mount.browser.test.ts`: **22/22 PASS** (`4044 ms`) — `ui panel transit-ride: raw=0.0001 ms, norm=0.0001 ms/frame`
