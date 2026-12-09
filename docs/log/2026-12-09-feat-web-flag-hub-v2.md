# 2026-12-09 — Flag Hub v2: Live Search Filter, 4 Experience Bundles & Updated Catalog Descriptions

**Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)  
**Branch:** `antigravity/feat-web-flag-hub-v2`  
**Scope:** Strictly inside `apps/web/src/flag-hub/**` + this log (zero edits to `apps/web/src/flags/`, `world-lab/`, `living-explore/`, `expedition-journal/`, `fast-travel/`, `field-guide/`, `packages/ui/`, `packages/core`, or `pnpm-lock.yaml`; cold-boot-diet safe).

## What Changed

1. **Live Search / Filter Bar (`apps/web/src/flag-hub/search.ts` & `boot.ts`):**
   - Added pure `filterFlagHubEntries(entries, query)` matching case-insensitive substring across flag name (`id`), title (`label`), milestone category, and description.
   - Added `attachFlagHubSearchEnhancer()` injecting an accessible `role="search"` + `role="searchbox"` bar, live match counter (`aria-live="polite"`), Clear button, and empty-state banner cleanly into `dialog.aw-flaghub-dialog` with zero `packages/ui/` edits, zero `innerHTML`, WCAG 2.2 AA (`>= 4.5:1`), `#5106`-clean CSS (zero `!important`, zero `.aw-ui[hidden]`, ref-counted `<style>`), `prefers-reduced-motion`, and full idempotent teardown in `stop()`.
   - Capture-phase `Escape` clears a non-empty searchbox first, respects any higher `<dialog open>`, and closes Flag Hub when empty.
2. **4 Curated 1-Click Experience Preset Bundles (`apps/web/src/flag-hub/presets.ts`):**
   - Placed at the top of `WEB_FLAG_HUB_PRESETS` (preserving all upstream `FLAG_HUB_PRESETS` + `flycycle-flight` IDs cleanly), using 100% verified flags registered in `apps/web/src/flags/` on `origin/main`:
     - **Living World** (`living-explore`)
     - **Scenic Flight** (`soaring-hud`, `ring-minimap`, `thermal-plumes`, `scenic-tour`, `sky-delighters`, `render-hifi`, `atmo-hifi`)
     - **O'Neill Habitat** (`oneill-cylinder`, `world-lab`, `habitat-telemetry`)
     - **AI Agents & Multiplayer** (`webmcp`, `agent-explorer`, `mcp-connect`, `shared-directory`, `live-presence`, `shared-edits`)
3. **Updated Wave 500+ Catalog Descriptions & Controls (`apps/web/src/flag-hub/presets.ts`):**
   - Added crisp curated descriptions for newly merged Wave 500+ flags (`living-explore`, `world-lab`, `oneill-cylinder`, `habitat-telemetry`, `soaring-hud`, `ring-minimap`, `sound-mixer`, `audio-compass`, `shared-directory`, `photo-studio`, `scenic-tour`, `ring-atlas`, `offline-cache`, `agent-explorer`, `mcp-connect`, `controls-guide`, `contextual-hud`, `weather-coupled`, `audio-director`, `thermal-plumes`, `shared-edits`, `live-presence`, `perf-profiler`) + hotkey controls (`world-lab`, `ring-minimap`, `photo-studio`).

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`15/15` incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`)
- `biome check apps/web/src/flag-hub/`: **PASS** (`9` files, `0` errors, `0` warnings)
- `tsc --noEmit` (`apps/web/tsconfig.json` & `tsconfig.node.json`): **PASS** (`0` errors)
- `@arcward/web` Node Vitest (`flag-hub/`, `skeleton/bundle-diet.test.ts`, `skeleton/flags.test.ts`): **5/5 files, 23/23 PASS** (`buildFlagHubUrl`: `0.0094 ms/call`)
- `@arcward/web` Chromium Vitest (`chromium-isolated` `src/flag-hub/flag-hub-v2.browser.test.ts`): **1/1 PASS** (`77 ms`, WCAG 2.2 AA `>= 4.5:1` verified on search input & Clear button against live `@arcward/ui` `mountUi`)
- `@arcward/web` full Chromium `vitest.copy.config.ts`: **55/55 files, 160/160 PASS** (`18.55 s`)
- `vite build apps/web`: **PASS** (`1,524` modules, `1.33 s`)
