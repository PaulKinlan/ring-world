# Log: #5283 — MV2 Ring Glider discoverability and Tools/Options modal polish

- **Issue:** `#5283` (follow-up from `docs/reviews/2026-12-11-gap-audit-and-ideas.md` and `#5224` minimal default HUD audit)
- **Branch:** `antigravity/feat-5283-glider-discoverability-and-modals` (based on `origin/main` `5114f4ef3`)
- **Date:** 2026-12-12

## Problem

1. **MV2 Ring Glider discoverability:** Default-on sim support exists (`packages/sim/src/thermals/system.ts`), allowing players in Walk mode to sprint-jump (`Shift+Space`) and tap `Space` again aloft (`> 1.1 m` AGL) — or hold `Space` near the Tier-1 Suit boost-hop apex (`velH <= 1.0 m/s`) — to deploy the Ring Glider (`Space` flares, `C` dives), yet the controls were absent from Help (`?`), Controls Guide, and Walk/Fly tooltips/hints.
2. **Tools & Options modal keyboard + narrow-viewport polish:**
   - Neither `dialog.aw-tooldock-dialog` nor `dialog.aw-opt-dialog` wrapped `Tab` / `Shift+Tab` inside the modal (`handleDialogTabTrap`).
   - Opening Options did not place initial focus inside the dialog (`closeBtn.focus()`, overridden by `showQualityRow()` only when `focus === 'quality'`).
   - Pressing `Escape` inside `<input type="search">` in Tools when populated could clear the search query instead of closing the modal, and live `TOOL_DOCK_EVENT` updates dropped focus on `.aw-tooldock-item` rows while `ArrowDown`/`ArrowUp` did not scroll newly highlighted items into view.
   - At `390×844`, `Tools` item metadata chips / descriptions and `Options` `.aw-opt-launchers` grid (`minmax(11em, 1fr)`) needed responsive wrapping and narrow-viewport padding/width guards (`@media (max-width: 520px)`).

## Changes

- **`packages/ui/src/dialog-motion.ts` (+ `packages/ui/src/dialog-motion.test.ts`):** Added shared `handleDialogTabTrap(ev, dialog)` helper wrapping `Tab` / `Shift+Tab` across visible focusables inside open dialogs (and Node unit tests covering forward/backward wrap, middle pass-through, outside focus recovery, modifier keys, hidden/`tabIndex: -1` skipping, and closed dialogs).
- **`packages/ui/src/panels/help/types.ts` (+ `packages/ui/src/panels/help/panel.test.ts`):** Added `Ring Glider (Walk)` (`Shift+Space`, `Space`) row in `HELP_CONTROL_SECTIONS` `movement` section and documented `hold Space at Suit apex to glide` on `Craft Tiers`.
- **`apps/web/src/controls-guide/bindings.ts` (+ `apps/web/src/controls-guide/controls-guide.test.ts`):** Added `Ring Glider (Soar)` (`keyboard`, `gamepad`) and `Ring Glider & Craft` (`touch`), updated Jump notes for sprint-jump -> Space aloft deployment, and renamed `Craft & Glider` -> `Craft Tiers`.
- **`packages/ui/src/panels/mode/panel.ts` (+ `packages/ui/src/panels/mode/panel.browser.test.ts`):** Added concise Glider tooltip copy on `Walk` / `Fly` radio buttons and a compact `.aw-fly-hint` (`[data-role="fly-glider-hint"]`) inside expanded `flyTools` (`@media (forced-colors: active)` styled), adding zero resting HUD clutter.
- **`packages/ui/src/panels/tool-dock/panel.ts` (+ `packages/ui/src/panels/tool-dock/panel.browser.test.ts`):** Added capture-phase `Escape` close + `handleDialogTabTrap` in `dialog` keydown listener, `scrollIntoView({ block: 'nearest' })` on `ArrowDown`/`ArrowUp`, focus restoration by `data-tool-id` across live `TOOL_DOCK_EVENT` re-renders, and flex wrapping / `overflow-wrap: anywhere` / `@media (max-width: 520px)` layout guards.
- **`packages/ui/src/panels/options/panel.ts` (+ `packages/ui/src/panels/options/panel.browser.test.ts`):** Focused `closeBtn` on `openModal()` (without overriding `focus === 'quality'`), wired `handleDialogTabTrap` on `dialog` keydown (removed cleanly in `destroy()`), clamped `.aw-opt-launchers` grid columns with `min(11em, 100%)`, and added `@media (max-width: 520px)` width/padding rules.

## Disjointness

- Untouched: `packages/core/**`, `packages/ui/src/style.ts`, `packages/ui/src/layout-overlap.browser.test.ts`, `packages/ui/src/i18n/**`, `apps/web/src/i18n/**`.

## Verification

- **Off-GPU uncached (`eb03cb632`):** `TURBO_FORCE=true pnpm check --strict --browser=none` -> `pnpm check passed on eb03cb632 in 18 s` (`0` cached, `7/7` tasks, `19/19` repo checks, `@arcward/ui` lint `294` files / tsc / Node `71` files `353` tests, `@arcward/web` lint `1351` files / tsc / Node `356` files `2172` tests / `vite build` `2801` modules).
- **Full uncached browser + WebGPU check (with `origin/main` `3d476b40d` merged cleanly):** Run on final commit SHA (`pnpm check passed on <sha>` posted on PR `#5285`).
