# 2026-12-09 — `ui-universe-chart` (Wave M6-B, #1393)

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Branch / PR:** `antigravity/feat-ui-universe-chart`
- **Issue:** Closes #1393
- **Task spec:** `docs/tasks/ui-universe-chart.md`

## What changed

- Added `docs/tasks/ui-universe-chart.md` defining Wave M6-B `packages/ui/src/panels/universe-chart/**` ownership, budgets, and definition of done.
- Implemented `packages/ui/src/panels/universe-chart/types.ts` (131 lines):
  - Layer-6 plain-data contracts (`SYSTEM_SPACE_FLAG = 'system-space'`, `UNIVERSE_CHART_EVENT`, `UNIVERSE_CHART_READY_EVENT`, `UNIVERSE_CHART_ACTION_EVENT`, `UniverseFlightMode`, `UniverseSystemEntry`, `UniverseChartPanelDetail`, `UniverseChartActionDetail`, `formatStarRangeAu`, `formatDistanceLy`, and `normalizeUniverseChartDetail`) with zero `@arcward/sim` imports.
- Implemented `packages/ui/src/panels/universe-chart/svg.ts` (84 lines):
  - Deterministic zero-`innerHTML` SVG constellation renderer differentiating current system (`ring halo`), Builders' Gate links (`diamond` + solid line), and charted systems (`circle` + dashed/unlinked markers) cleanly without colour alone.
- Implemented `packages/ui/src/panels/universe-chart/panel.ts` (570 lines):
  - Strictly dormant panel (`id: 'universe-chart'`, `area: 'bottom-left'`, `order: 76`): starts `host.hidden = true` with zero DOM children, zero `<style>` injection, and zero per-frame work until activated via `UNIVERSE_CHART_EVENT`.
  - Compact launcher pill opening an accessible `<dialog>` star chart with destination inspector, `Launch From Rim Port` / `Return to Rim Port` & `Board Gate Jump` / `Engage Jump Drive` CTAs, `.aw-ui button.aw-uchart-*` specificity, `forced-colors: active`, `.aw-clean`, `aria-live="polite"`, Escape focus restore, zero `innerHTML`, zero free-text inputs.
- Added additive alphabetical re-exports in `packages/ui/src/index.ts` strictly between `./panels/transit-ride/types.ts` and `./panels/world-markings/types.ts` (cleanly above zero overlap with `#1340`, `#1345`, `#1360`, and `#1390`).
- Added Node (`universe-chart.test.ts`, 72 lines) and Chromium (`universe-chart.browser.test.ts`, 192 lines) test suites.

## Measurements & Verification (`antigravity/feat-ui-universe-chart` on `origin/main`)

- `pnpm --filter @arcward/ui lint` (`biome check .`, 141 files): **PASS** (`0` warnings/errors)
- `pnpm --filter @arcward/ui typecheck`: **PASS**
- `pnpm --filter @arcward/ui exec vitest run --project node`: **28/28 files (118/118 tests) PASS** (`595 ms`)
- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/web build`: **PASS** (`565` modules, `573 ms`)
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/universe-chart/universe-chart.browser.test.ts src/mount.browser.test.ts src/layout-overlap.browser.test.ts`: **3/3 files (28/28 tests) PASS (`5.33 s`)**:
  - `layout-overlap.browser.test.ts`: **4/4 PASS** (`45 ms`)
  - `universe-chart.browser.test.ts`: **2/2 PASS** (`492 ms`) — `measureBudget`: `dormant = 0.00003 ms` (budget `0.010 ms`), `active = 0.01433 ms` (budget `0.150 ms`)
  - `mount.browser.test.ts`: **22/22 PASS** (`4178 ms`) — `ui panel universe-chart: raw=0.0001 ms, norm=0.0001 ms/frame`
