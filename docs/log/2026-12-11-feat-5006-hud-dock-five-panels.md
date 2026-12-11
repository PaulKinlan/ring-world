# Dock transit, lore-decoder, gear, system-space & a11y-settings in Tools, enable by default, and align traversal-feel docs

Date: 2026-12-11. Tool: Antigravity (`ui-craft`). Closes `#5006`. Follows decisions `2026-12-11-hud-play-controls-on-the-right`, `2026-12-11-tools-one-at-a-time`, and `2026-12-11-flags-on-as-much-as-possible`.

## What changed

- **Desktop Tools-dock launcher homing (`packages/ui/src/style.ts`):** When `.aw-ui:not(.aw-phone)` has an active `.aw-top-right > .aw-p-tool-dock:not([hidden])` at `@media (min-width: 641px)`, the resting collapsed launcher buttons for `.aw-p-a11y-settings` (`.aw-a11y-open`), `.aw-p-gear` (`.aw-gear-open`), `.aw-p-script-decoder` (`.aw-decoder-open`), `.aw-p-transit-ride` (`.aw-transit-open`), and `.aw-p-universe-chart` (`.aw-uchart-open`) are hidden (`display: none`) and their `.aw-bottom-left` sections collapse so they no longer overflow the left HUD column or push the controls hint onto the Time panel at `1440x900` or `1280x720`. When any of their `<dialog open>` modals is open (`display: contents`), or `.aw-transit-ride-card:not([hidden])` is active, or on phone sheets (`.aw-phone`), or when `tool-dock` is absent (`?flags=no-ui-tool-dock` or standalone panel harnesses), the panel/card remains visible as before.
- **Tools dock catalog & shortcut-first dispatch (`apps/web/src/tool-dock/boot.ts`):** Added `transit` (`Z`), `lore-decoder` (`Shift+L`), `gear` (`Shift+G`), and `system-space` (`Shift+U`) to `DEFAULT_TOOL_DOCK_CATALOG` alongside `a11y-settings`, added `dialogSelector` and `preferTriggerKey` support (with `triggerKey.shiftKey`) so active docked entries fire their module hotkey first when present and cleanly fall back to clicking their launcher selector if the `<dialog open>` element did not open.
- **Default flags & `traversal-feel` alignment (`apps/web/src/skeleton/wire.ts`, `apps/web/src/options-drawer/preferences.ts`, `README.md`):**
  - Exported `DOCKED_TOOLS_DEFAULT_FLAGS` (`transit`, `lore-decoder`, `gear`, `system-space`, `a11y-settings`) and spread it into `SKELETON_DEFAULT_FLAGS`, skipping it on `lowStart: true` (phones, `?q=low`, lighter-graphics opt-in) like `LIVING_RING_DEFAULT_FLAGS` and `WORLD_OBJECTS_DEFAULT_FLAGS`. `?flags=no-<flag>` turns any of them off individually.
  - Added `'traversal-feel'` explicitly to `SKELETON_DEFAULT_FLAGS` so `README.md` (and `?flags=no-traversal-feel`) matches the bare-link walk/sprint default actually booted (`walk-mechanics.browser.test.ts` / `#4785`).
  - Updated `lore-decoder` in `OPTION_TOGGLE_CATALOG` (`defaultOn: true`, `shortcut: 'Shift+L'`) to stay in parity with core defaults.
  - Regenerated `README.md` (`266 flags, 134 on by default`) with `flags-doc.test.ts`.
- **Tests:** Added/updated regression tests in `packages/ui/src/layout-overlap.browser.test.ts`, `apps/web/src/tool-dock/boot.test.ts`, `apps/web/src/skeleton/wire.test.ts`, `apps/web/src/skeleton/skeleton-test-helpers.ts`, and `apps/web/src/a11y-settings/boot.test.ts`.

## What was checked (off-GPU Node + build pre-check before Draft PR)

Chromium browser tests (including `layout-overlap.browser.test.ts`) are queued on `[chromium-slot]` until `main-red` (`#5117` / `PR #5120`) merges into `main`. Measured so far on latest edits:

- `biome check` across all 9 modified code/doc files: passed (`0` issues).
- `tsc --noEmit` (`packages/ui/tsconfig.json`, `apps/web/tsconfig.json`, `apps/web/tsconfig.node.json`): passed.
- Repo checks (`node --experimental-strip-types tools/check/src/cli.ts`): `19/19` passed (`layers`, `imports`, `determinism`, `task files`, `wgsl`, `lockfile`, `decisions`, `models`, `perf-now`, `exports`, `wasm-budget`, `no-innerhtml`, `no-aw-ui-hidden`, `ui-hygiene`, `hud-z-ladder`, `ip-hygiene`, `content-manifest`, `test-hygiene`, `pr-quality-guards`).
- `@arcward/ui` Node Vitest: `68` files / `333` tests passed.
- `@arcward/web` Node Vitest: `330` files / `1955` tests passed.
- `vite build apps/web`: `✓ built in 1.63s`.
- Real-GPU frame cost measurement for active `transit-ride` / `gear` / `lore-decoder` / `system-space` effects on hardware GPU: `needs-gpu-check` (shader passes `inscriptions`, `survey-lens`, `system-space`, and `transit-ride` exit at `0` GPU draws when idle).
