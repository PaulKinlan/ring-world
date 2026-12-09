# 2026-12-09 — `ui-a11y-settings` (Wave M4/M5, #1335)

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Branch / PR:** `antigravity/feat-ui-a11y-settings`
- **Issue:** Closes #1335
- **Task spec:** `docs/tasks/ui-a11y-settings.md`

## What changed

- Added `docs/tasks/ui-a11y-settings.md` defining `packages/ui/src/panels/a11y-settings/**` ownership, budgets, and definition of done.
- Implemented `packages/ui/src/panels/a11y-settings/types.ts` (176 lines):
  - Contracts (`A11Y_SETTINGS_FLAG`, `A11Y_SETTINGS_EVENT`, `A11Y_SETTINGS_READY_EVENT`, `A11Y_SETTINGS_CHANGE_EVENT`, `A11Y_SETTINGS_STORAGE_KEY`), clamping helpers (`clampA11yScale` `[0.75..2.0]`, `clampCaptionScale` `[0.85..1.75]`, `clampGain` `[0..1]`), safe `localStorage` persistence (`loadA11yPreferences`, `saveA11yPreferences`), and `.aw-ui` CSS token writer (`applyA11yPreferencesToHost`: `--aw-scale`, `--aw-caption-scale`, `data-aw-hc`, `--aw-bg-alpha`, `--aw-line`, `--aw-control-line`, `--aw-dim`, `data-aw-reduced-motion`) with zero edits to `style.ts`.
- Implemented `packages/ui/src/panels/a11y-settings/panel.ts` (576 lines):
  - Strictly dormant panel (`id: 'a11y-settings'`, `area: 'bottom-left'`, `order: 74`): starts `host.hidden = true` with zero DOM children, zero `<style>` injection, and zero per-frame work until activated via `A11Y_SETTINGS_EVENT`.
  - Accessible `<dialog>` with UI Scale range + quick preset buttons (`75%..200%`), High-Contrast Scrim, Reduce Motion, Soften Flashes (`< 3 Hz`), Mono Audio toggles, Caption Text Size & Ambience/Effects/UI level sliders, `.aw-ui button.aw-a11y-*` specificity, `forced-colors: active`, `.aw-clean`, `aria-live="polite"`, Escape focus restore, zero `innerHTML`, and zero free-text inputs.
- Added additive alphabetical re-exports at the top of `packages/ui/src/index.ts` cleanly before `./panels/artifacts/types.ts`.
- Added Node (`a11y-settings.test.ts`, 110 lines) and Chromium (`a11y-settings.browser.test.ts`, 173 lines) test suites.

## Measurements & Verification (`antigravity/feat-ui-a11y-settings` on latest `origin/main`)

- `pnpm --filter @arcward/ui lint` (`biome check .`, 130 files): **PASS** (`0` issues)
- `pnpm --filter @arcward/ui typecheck`: **PASS**
- `pnpm --filter @arcward/ui exec vitest run --project node`: **26/26 files (115/115 tests) PASS** (`441 ms`)
- `node tools/check/src/cli.ts`: **PASS** (layers, imports, determinism, task files, wgsl, lockfile, decisions)
- `pnpm --filter @arcward/web build`: **PASS** (`526` modules, `483 ms`)
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/a11y-settings/a11y-settings.browser.test.ts src/a11y.browser.test.ts src/mount.browser.test.ts src/layout-overlap.browser.test.ts`: **4/4 files (33/33 tests) PASS (`6.08 s`)**:
  - `layout-overlap.browser.test.ts`: **3/3 PASS** (`38 ms`)
  - `a11y.browser.test.ts`: **6/6 PASS** (`355 ms`)
  - `a11y-settings.browser.test.ts`: **2/2 PASS** (`484 ms`) — `measureBudget`: `dormant = 0.00003 ms` (budget `0.010 ms`), `active = 0.00680 ms` (budget `0.150 ms`)
  - `mount.browser.test.ts`: **22/22 PASS** (`4138 ms`) — `ui panel a11y-settings: raw=0.0001 ms, norm=0.0001 ms/frame`
