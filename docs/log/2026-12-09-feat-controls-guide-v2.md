# 2026-12-09 — Controls Guide v2: Categorized Hotkey Reference (`Alt+Shift+0..9` + `Alt+Shift+N`) & Live Filter

**Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)  
**Branch:** `antigravity/feat-controls-guide-v2`  
**Scope:** Strictly inside `apps/web/src/controls-guide/**` + this log (zero edits to `apps/web/src/flags/controls-guide.ts`, `photo-studio/`, `living-explore/`, `flag-hub/`, `packages/ui/`, `packages/core`, or `pnpm-lock.yaml`; cold-boot-diet safe; preserves `#2658` exact `COMPASS`-adjacent `?` trigger button placement).

## What Changed

1. **4 Categorized Hotkey Reference Sections (`bindings.ts`):**
   - Reorganized all Keyboard/Trackpad, Touch, and Gamepad bindings (with live `arcward.a11y.v1` motor preset & hold-to-toggle adaptation) into 4 crisp categories:
     - **Movement & Flight** (`movement-flight`, incl. `Alt+Shift+6` Soaring Flight HUD)
     - **World & O'Neill Habitats** (`world-oneill`, incl. `Alt+Shift+0` World Lab, `Alt+Shift+5` Ring & O'Neill Mini-Map, `Alt+Shift+3` Naturalist Field Guide, `Alt+Shift+L · Shift+F` Explore Modes & Flag Hub)
     - **Navigation & Tools** (`navigation-tools`, incl. `Alt+Shift+2` Fast Travel, `Alt+Shift+1` Expedition Journal, `J` Atlas, `H` Clean View, `Alt+Shift+D · Alt+Shift+K`, `?`)
     - **Photo, Audio & AI Agents** (`photo-audio-ai`, incl. `Alt+Shift+9` Photo Studio, `P` Photo Mode, `Alt+Shift+4` Soundscape Mixer, `Alt+Shift+8` 3D Audio Compass, `Alt+Shift+N` Invite AI Agent, `Alt+Shift+7` Shared Worlds Directory, `Alt+Shift+V · Alt+Shift+P`)
   - Added pure `filterControlGroups(groups, query)` matching case-insensitive substring across category title, action, keycap, and note.
2. **Live Filter Searchbox & Capture-Phase Escape (`boot.ts`):**
   - Added an accessible `role="search"` / `role="searchbox"` filter bar inside `dialog.aw-cg-dialog`, `aria-live="polite"` match count, Clear button, and empty-state reset banner — zero `innerHTML`, WCAG 2.2 AA `>= 4.5:1`, `#5106`-clean CSS, `prefers-reduced-motion`, `forced-colors`.
   - Capture-phase `Escape` clears a non-empty filter first while keeping the dialog open, and closes the modal when empty; resets filter on close; detaches capture-phase listener cleanly in `stop()`.
   - Preserved `#2658` `button.aw-cg-trigger` placement (`top: max(14px, env(safe-area-inset-top, 0px)); left: calc(50% + 132px); z-index: 16;`) byte-for-byte.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`15/15` incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`)
- `biome check apps/web/src/controls-guide/`: **PASS** (`4` files, `0` issues)
- `tsc --noEmit` (`apps/web/tsconfig.json` & `tsconfig.node.json`): **PASS** (`0` errors)
- `@arcward/web` Node Vitest (`controls-guide/`, `skeleton/bundle-diet.test.ts`, `flag-hub/catalog.test.ts`, `skeleton/flags.test.ts`): **4/4 files, 19/19 PASS** (`1.27 s`)
- `@arcward/web` Chromium Vitest (`chromium-isolated` `src/controls-guide/controls-guide.browser.test.ts`): **1/1 PASS** (`35 ms`, `#2658` trigger non-overlap vs `COMPASS` & `Captions`, all 4 categories & `Alt+Shift+0..9`/`N`, live searchbox + Clear + empty-state + capture-phase Escape, WCAG 2.2 AA `>= 4.5:1` across trigger, tabs, keycaps, searchbox & Clear button)
- `vite build apps/web`: **PASS** (`1,567` modules, `1.43 s`)
