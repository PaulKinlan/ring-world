# 2026-12-16 — Modularize `options-drawer/boot.ts` & Graduate Allowlist (#6955)

- **Task:** `#6955` (`Refs #5374`)
- **Branch:** `antigravity/web-options-drawer-boot-split-6955`

## Changes
Split `apps/web/src/options-drawer/boot.ts` (`1,769` LOC) cleanly into cohesive, acyclic submodules strictly `<= 600` LOC under `apps/web/src/options-drawer/boot/` while preserving every existing named export (`OPTIONS_DRAWER_CSS`, `OPTIONS_DRAWER_STYLE_ID`, `OPTIONS_DRAWER_HOTKEY_LABEL`, `HABITAT_SELECT_EVENT`, `HABITAT_CHANGED_EVENT`, `HabitatPresetId`, `HabitatSelectDetail`, `OptionsDrawerController`, `AttachOptionsDrawerOptions`, `isOptionsCleanViewActive`, `shouldToggleOptionsDrawerKey`, `shouldHandleOptionsDrawerEscape`, `attachOptionsDrawer`) identically from `boot.ts`:

- `apps/web/src/options-drawer/boot.ts` (`311` LOC) — Relative flag glob discovery (`import.meta.glob`), controller wiring, dialog open/close lifecycle, teardown, and clean public re-exports.
- `apps/web/src/options-drawer/boot/types.ts` (`94` LOC) — Public `HabitatPresetId`, `HabitatSelectDetail`, `OptionsDrawerController`, `AttachOptionsDrawerOptions` contracts and internal runtime state/DOM ref interfaces.
- `apps/web/src/options-drawer/boot/helpers.ts` (`381` LOC) — Event/style constants, ref-counted stylesheet injection, bare-UI Options pill suppression (`#6030`), Clean View / modal / shortcut / Escape guards, a11y storage helpers, and slider factory.
- `apps/web/src/options-drawer/boot/sync-ui.ts` (`217` LOC) — Category tabs & counts, pack pressed states, sliders, section visibility, reload banner, status readout, and catalog option row rendering.
- `apps/web/src/options-drawer/boot/actions.ts` (`475` LOC) — Live flag apply/stop, a11y patch & mute toggles, FOV clamping, habitat preset switching, option toggles & auto resets, Field/Ring-Travel pack toggles, reload URL builder, and defaults reset.
- `apps/web/src/options-drawer/boot/dom-sections.ts` (`391` LOC) — Habitat & Visual Quality (with Life Density & Living Ring guidance), Audio & Captions Mix, and Comfort & Accessibility (with FOV & Chrome Caps) DOM sections.
- `apps/web/src/options-drawer/boot/dom.ts` (`283` LOC) — Trigger pill mount, dialog shell, header actions, search/category toolbar, reload banner, features list, and status line assembly.
- `apps/web/src/options-drawer/boot/events.ts` (`147` LOC) — Dialog cancel/close/backdrop-click, capture-phase keyboard shortcut & Escape handling, `arcward:select-habitat`, and perf HUD sync bindings.
- `apps/web/src/options-drawer/boot/barrel.test.ts` (`85` LOC) — Runtime export parity, CSS forced-colors/zero-`!important`, `<= 600` LOC, and acyclic import DAG unit tests.
- `tools/check/src/ratchets/god-files-allowlist.json` — Graduated `"apps/web/src/options-drawer/boot.ts": 1769` out of the allowlist (`-1,769` cap LOC).

## Verification
- **Stage-1 off-GPU (`--strict --browser=none`):** passed in `39 s`:
  - `repo checks`: `24/24` passed in `4.8 s` (including `max-loc`, `dead-code`, `ip-hygiene`, `no-innerhtml`, `ui-hygiene`, `hud-z-ladder`, `ratchets`).
  - `typecheck, lint, Node tests, and build (affected)`: passed in `33.7 s` (`@arcward/tool-check` `33/33` files / `241/241` tests, `@arcward/web:test:node` `484/484` files / `2943/2943` tests incl. `src/options-drawer/` `5/5` / `24/24` and `src/flags/clean-view-coverage.test.ts` `3/3`).
  - `bundle-budget ratchet (post-build)`: passed.
- **Stage-2 full `pnpm check` (Chromium, default worker cap):** executed on latest committed HEAD with `origin/main` merged cleanly; exact commit SHA and per-suite pass counts recorded in the PR check comment (`pnpm check passed on <short sha>`).
