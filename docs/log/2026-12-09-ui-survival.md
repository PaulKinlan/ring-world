# 2026-12-09 — `ui-survival` (Wave M5-A, #1330)

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Branch / PR:** `antigravity/feat-ui-survival`
- **Issue:** Closes #1330 (Refs #1329 `sim-survival`)
- **Task spec:** `docs/tasks/ui-survival.md`

## What changed

- Added `docs/tasks/ui-survival.md` defining `packages/ui/src/panels/survival/**` ownership, budgets, and definition of done.
- Implemented `packages/ui/src/panels/survival/types.ts` (122 lines):
  - Layer-6 plain-data mirror of `sim-survival` (`#1329`): `SIM_SURVIVAL_FLAG = 'survival'`, `SURVIVAL_HUD_EVENT`, `SURVIVAL_READY_EVENT`, `SURVIVAL_ACTION_EVENT`, `SurvivalAlertLevel`, `SurvivalHazardFlags`, `SurvivalHudDetail`, `SurvivalActionDetail`, `formatSurvivalStatBadge`, `formatSurvivalAlertLabel`, and `normalizeSurvivalHudDetail` with zero `@arcward/sim` imports.
- Implemented `packages/ui/src/panels/survival/panel.ts` (516 lines):
  - Strictly dormant panel (`id: 'survival'`, `area: 'bottom-left'`, `order: 66`): starts `host.hidden = true` with zero DOM children, zero `<style>` injection, and zero per-frame work until `SURVIVAL_HUD_EVENT` sets `active: true` (and `visible !== false`).
  - Calm in-place meter updates (`Water`, `Food`, `Warmth`, `Air`, plus contextual `Health` row), non-colour badges (`OK`, `LOW`, `CRIT`, `Nominal`, `Advisory`, `Warning`, `Critical`), shelter/pressurization state, environmental summary (`°C · Air % · Damp/Wet`), active hazard chips, and `Drink` / `Eat` / `Rest` / `Respawn at Shelter` controls.
  - `.aw-ui button.aw-survival-*` specificity, `forced-colors: active`, `.aw-clean` suppression, `aria-live="polite"` transitions, zero `innerHTML`, zero free-text inputs.
- Added additive alphabetical re-exports in `packages/ui/src/index.ts` strictly between `./panels/survey-callouts/types.ts` and `./panels/thermals/types.ts` (disjoint from `#1314`, `#1328`, and `#1340`).
- Added Node (`survival.test.ts`, 69 lines) and Chromium (`survival.browser.test.ts`, 212 lines) test suites.

## Measurements & Verification (`antigravity/feat-ui-survival` on `origin/main`)

- `pnpm --filter @arcward/ui lint` (`biome check .`, 130 files): **PASS** (`0` issues)
- `pnpm --filter @arcward/ui typecheck`: **PASS**
- `pnpm --filter @arcward/ui exec vitest run --project node`: **26/26 files (114/114 tests) PASS** (`427 ms`)
- `node tools/check/src/cli.ts`: **PASS** (layers, imports, determinism, task files, wgsl, lockfile, decisions)
- `pnpm --filter @arcward/web build`: **PASS** (`531` modules, `437 ms`)
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/survival/survival.browser.test.ts src/mount.browser.test.ts src/layout-overlap.browser.test.ts`: **3/3 files (27/27 tests) PASS (`5.39 s`)**:
  - `layout-overlap.browser.test.ts`: **3/3 PASS** (`48 ms`)
  - `survival.browser.test.ts`: **2/2 PASS** (`458 ms`) — `measureBudget`: `dormant = 0.00003 ms` (budget `0.010 ms`), `active = 0.00282 ms` (budget `0.150 ms`)
  - `mount.browser.test.ts`: **22/22 PASS** (`4053 ms`) — `ui panel survival: raw=0.0001 ms, norm=0.0001 ms/frame`
