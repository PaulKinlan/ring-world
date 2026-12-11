# Dock transit, lore-decoder, gear, system-space & a11y-settings in Tools, enable by default, and align traversal-feel docs

Date: 2026-12-11. Tool: Antigravity (`ui-craft`). Closes `#5006`. Follows decisions `2026-12-11-hud-play-controls-on-the-right`, `2026-12-11-tools-one-at-a-time`, and `2026-12-11-flags-on-as-much-as-possible`.

## What changed

- **Desktop Tools-dock launcher homing (`packages/ui/src/style.ts`):** When `.aw-ui:not(:has(.aw-menu-btn))` has an active `.aw-top-right > .aw-p-tool-dock:not([hidden])` at `@media (min-width: 641px)`, the resting collapsed launcher buttons for `.aw-p-a11y-settings` (`.aw-a11y-open`), `.aw-p-gear` (`.aw-gear-open`), `.aw-p-script-decoder` (`.aw-decoder-open`), `.aw-p-transit-ride` (`.aw-transit-open`), and `.aw-p-universe-chart` (`.aw-uchart-open`) are hidden (`display: none`) and their `.aw-bottom-left` sections collapse so they no longer overflow the left HUD column or push the controls hint onto the Time panel at `1440x900` or `1280x720`. When any of their `<dialog open>` modals is open (`display: contents`), or `.aw-transit-ride-card:not([hidden])` is active, or on phone sheets (detected via `.aw-menu-btn` without emitting mobile stylesheet tokens into base `UI_STYLE`), or when `tool-dock` is absent (`?flags=no-ui-tool-dock` or standalone panel harnesses), the panel/card remains visible as before.
- **Tools dock catalog & shortcut-first dispatch (`apps/web/src/tool-dock/boot.ts`):** Added `transit` (`Z`), `lore-decoder` (`Shift+L`), `gear` (`Shift+G`), and `system-space` (`Shift+U`) to `DEFAULT_TOOL_DOCK_CATALOG` alongside `a11y-settings`, added `dialogSelector` and `preferTriggerKey` support (with `triggerKey.shiftKey`) so active docked entries fire their module hotkey first when present and cleanly fall back to clicking their launcher selector if the `<dialog open>` element did not open.
- **Default flags & `traversal-feel` alignment (`apps/web/src/skeleton/wire.ts`, `apps/web/src/options-drawer/preferences.ts`, `README.md`):**
  - Exported `DOCKED_TOOLS_DEFAULT_FLAGS` (`transit`, `lore-decoder`, `gear`, `system-space`, `a11y-settings`) and spread it into `SKELETON_DEFAULT_FLAGS`, skipping it on `lowStart: true` (phones, `?q=low`, lighter-graphics opt-in) like `LIVING_RING_DEFAULT_FLAGS` and `WORLD_OBJECTS_DEFAULT_FLAGS`. `?flags=no-<flag>` turns any of them off individually.
  - Added `'traversal-feel'` explicitly to `SKELETON_DEFAULT_FLAGS` so `README.md` (and `?flags=no-traversal-feel`) matches the bare-link walk/sprint default actually booted (`walk-mechanics.browser.test.ts` / `#4785`).
  - Updated `lore-decoder` in `OPTION_TOGGLE_CATALOG` (`defaultOn: true`, `shortcut: 'Shift+L'`) to stay in parity with core defaults.
  - Regenerated `README.md` (`270 flags, 134 on by default`) with `pnpm --filter @arcward/web flags:doc` after merging `origin/main` (`35174bd37`).
- **Tests:** Added/updated regression tests in `packages/ui/src/layout-overlap.browser.test.ts`, `apps/web/src/tool-dock/boot.test.ts`, `apps/web/src/skeleton/wire.test.ts`, `apps/web/src/skeleton/skeleton-test-helpers.ts`, and `apps/web/src/a11y-settings/boot.test.ts`.

## What was checked

- Merged `origin/main` (`35174bd37`) cleanly and updated `README.md` via `flags:doc`.
- `pnpm check --strict` prior to replacing `:not(.aw-phone)` with `:not(:has(.aw-menu-btn))` verified:
  - `repo checks`: `19/19` passed.
  - `@arcward/ui:test:node`: `68/68` files / `333/333` tests passed.
  - `@arcward/web:test:node`: `339/339` files / `2026/2026` tests passed.
  - `@arcward/web:test:browser`: `chromium-isolated` `117/117` files / `392/392` tests passed + `vitest.copy` `22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)` passed.
  - Targeted Chromium verification after switching `.aw-ui:not(:has(.aw-menu-btn))` in `packages/ui/src/style.ts`: `layout-overlap.browser.test.ts` `12/12` + `mobile-layout.browser.test.ts` `22/22` passed (`34/34` in `1.66s`); full `pnpm check --strict` runs on the final clean commit SHA (`PR #5122`).
- Real-GPU frame cost measurement for active `transit-ride` / `gear` / `lore-decoder` / `system-space` effects on hardware GPU: `needs-gpu-check` (shader passes `inscriptions`, `survey-lens`, `system-space`, and `transit-ride` exit at `0` GPU draws when idle).
