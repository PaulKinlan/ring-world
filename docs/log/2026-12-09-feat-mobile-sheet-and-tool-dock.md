# Session Log — Dynamic M2–M6 Phone Sheet Containment & `?flags=ui-tool-dock` Command Dock

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-mobile-sheet-and-tool-dock`

## What changed

1. **Dynamic M2–M6 Phone Sheet Containment (`packages/ui/src/mobile-layout.ts`, `packages/ui/src/panels/mobile-menu/panel.ts`):**
   - Added `PHONE_STAY_PANEL_IDS` (non-interactive spatial HUDs, `mobile-menu`, and `touch-controls`) and `classifyPhonePanel(panelId)` so any panel not explicitly pinned to the centre slots or stay list — including all M2–M6 and future opt-in panels (`atlas`, `craft`, `weather-hud`, `cairns`, `echo-stones`, `world-markings`, `flag-hub`, `tool-dock`, etc.) — automatically folds into `.aw-sheet` on coarse-pointer `< 500 px` viewports while preserving exact M1 panel ordering and restoring every panel cleanly on resize back to desktop/tablet.

2. **1-Button / `/` Command & Tool Dock (`packages/ui/src/panels/tool-dock/**`, `apps/web/src/tool-dock/boot.ts`, `apps/web/src/flags/ui-tool-dock.ts`):**
   - Added dormant `tool-dock` panel (`el.hidden = true`, zero DOM / `<style>` / per-frame work when inactive) activated via `TOOL_DOCK_EVENT`, offering a single `Tools /` pill and accessible `<dialog>` with instant search filtering, `ArrowDown`/`ArrowUp` + `Enter` keyboard invocation, WCAG 2.2 AA `>= 4.5:1` contrast, `forced-colors`, `prefers-reduced-motion`, Clean View `.aw-clean`, IME/editable/modal guards, and zero `innerHTML`.
   - Added lazy-loaded `?flags=ui-tool-dock` flag (auto-discovered by Flag Hub) routing 1-click actions either directly to live in-page tools (`Photo Mode`, `Atlas`, `Craft`, `Echo-Stones`, `Cairns`, `World Markings`, `Flag Hub`, `A11y Settings`, `Interaction v2`, `Quick-Jump`, `Next Overlook`, `Clean View`) or cleanly enabling the tool's flag via `?flags=`.
   - Regenerated `packages/ui/src/index.ts` via `gen-exports`.

## Verification

- `node tools/check/src/cli.ts`: PASS (all 13 checks incl. `exports`, `no-innerhtml`, `no-aw-ui-hidden`)
- `biome check`: PASS (`0` issues)
- `tsc --noEmit` (`packages/ui`, `apps/web` browser + node): PASS (`0` errors)
- Node Vitest: `packages/ui` (`mobile-layout.test.ts`, `panels/mobile-menu/panel.test.ts`, `panels/tool-dock/panel.test.ts`); `apps/web` (`tool-dock/boot.test.ts`, `flag-hub/catalog.test.ts`, `skeleton/flags.test.ts`)
- Chromium Vitest (`chromium-isolated`): `packages/ui` (`mobile-layout.browser.test.ts`, `panels/tool-dock/panel.browser.test.ts`, `mount.browser.test.ts`)
- `vite build apps/web`: PASS
