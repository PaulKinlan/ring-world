# Log: `ui-flag-hub` — Feature & Milestone Flag Explorer Panel (`#1414`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`ui-craft`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/feat-ui-flag-hub`
- **Issue:** `#1414` (`ui-flag-hub`)

## What Was Built

1. **Public Contract (`packages/ui/src/panels/flag-hub/types.ts` + additive `packages/ui/src/index.ts` between `field-journal` and `inventory`):**
   - Constants: `FLAG_HUB_FLAG = 'flag-hub'`, `FLAG_HUB_EVENT = 'arcward:flag-hub'`, `FLAG_HUB_APPLY_EVENT = 'arcward:flag-hub-apply'`, `FLAG_HUB_READY_EVENT = 'arcward:flag-hub-ready'`.
   - Structured milestone catalog (`FLAG_HUB_MILESTONES`, `FLAG_HUB_CATALOG`) covering `M2 Craft & Audio`, `M3 Living Ring`, `M4 Transit / Lore / Building`, `M5 Survival & Inventory`, `M6 Beyond the Ring`, and dynamic runtime-discovered `Other Registered Flags` via `availableFlags` (`FlagHubItem`).
   - Curated Showcase Bundles (`FLAG_HUB_PRESETS`): `Living Ring`, `Chord Flight`, `Survival + Building`, and `System Space`.
   - Event & URL parity helpers (`normalizeFlagToken`, `normalizeFlagList`, `parseFlagsQuery`, `formatFlagsQuery`, `toggleFlagInList`, `applyPresetToFlags`, `matchingPresetId`, `mergeEntriesWithAvailable`, `normalizeFlagHubDetail`), supporting both standalone `visible`/`open` payloads and `@light`'s `web-flag-hub-flag` (`PR #1420`) `{ active, visible, activeFlags, availableFlags, urlPreview }` + `{ flags, keepHub, presetId, source, urlQuery }` on `FLAG_HUB_APPLY_EVENT`.
2. **Dormant Panel & Modal UI (`packages/ui/src/panels/flag-hub/panel.ts`):**
   - Auto-discovered `Panel` (`id: 'flag-hub'`, `area: 'bottom-left'`, `order: 78`) starting strictly dormant (`el.hidden = true`, `0` DOM children, `0` `<style>` injection, `0` per-frame work).
   - Native `<dialog class="aw-flaghub-dialog">` with `.aw-ui button.aw-flaghub-*` CSS specificity, solid WCAG 2.2 AA (`>= 4.5:1`) contrast palette (`#0e1420` / `#f4f7fc`), `0.75–2.0x` `--aw-scale` scaling, `@media (forced-colors: active)`, zero `innerHTML`, and zero free-text inputs.
3. **Tests & Spec:**
   - Spec: `docs/tasks/ui-flag-hub.md`.
   - Node tests (`packages/ui/src/panels/flag-hub/flag-hub.test.ts`): `5/5` tests covering milestones, presets, sanitization, implied dependencies, custom flag preservation, and `active`/`availableFlags` bridging.
   - Chromium tests (`packages/ui/src/panels/flag-hub/flag-hub.browser.test.ts`): `2/2` tests verifying zero-cost dormancy, `5` milestones + `4` presets, WCAG AA contrast across buttons/chips, `200%` `--aw-scale` viewport containment, `FLAG_HUB_APPLY_EVENT` emission, `web-flag-hub-flag` event parity, and `measureBudget` compliance.

## Measurements & Verification

- `pnpm exec biome check packages/ui/src/panels/flag-hub packages/ui/src/index.ts`: PASS (`0` errors, `0` warnings).
- `pnpm --filter @arcward/ui typecheck`: PASS.
- `pnpm --filter @arcward/ui lint`: PASS.
- `pnpm --filter @arcward/ui exec vitest run --project node --reporter=dot`: `31/31` files (`128/128` tests) PASS.
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/flag-hub/flag-hub.browser.test.ts src/a11y.browser.test.ts src/layout-overlap.browser.test.ts`: `3/3` files (`12/12` tests) PASS (`1.93 s`).
  - `[flag-hub/ui] dormant=0.00090 ms` (real budget `<= 0.020 ms`, CI 10x limit `0.200 ms`).
  - `[flag-hub/ui] active=0.00678 ms` (real budget `<= 0.200 ms`, CI 10x limit `2.000 ms`, `factor=1.00`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`).
- `pnpm --filter @arcward/web typecheck` + `pnpm --filter @arcward/web build`: PASS (`590` modules, `586 ms`).
