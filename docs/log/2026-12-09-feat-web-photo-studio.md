# 2026-12-09 — Cinematic Photo Studio & Postcard Capture (`?flags=photo-studio`)

**Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)  
**Branch:** `antigravity/feat-web-photo-studio`  
**Scope:** Strictly inside `apps/web/src/photo-studio/**`, `apps/web/src/flags/photo-studio.ts`, and this log (zero edits to `photo-mode/`, `living-explore/`, `world-lab/`, `controls-guide/`, `mcp-connect/`, `flag-hub/`, `packages/ui/`, `packages/core`, or `pnpm-lock.yaml`; cold-boot-diet safe).

## What Was Built

1. **Cold-Boot-Diet-Safe Lazy Flag (`apps/web/src/flags/photo-studio.ts`):**
   - Zero eager value imports from `@arcward/{audio,render,sim,terrain,ui,worldgen}`; dynamically loads `../photo-studio/boot.ts` inside `apply()` with full idempotent teardown.
2. **Pure Composition Geometry, Aspect Crop, Stamp Metadata & Canvas2D Composer (`apps/web/src/photo-studio/model.ts`):**
   - **Composition Guides:** `Off`, **Rule of Thirds** (`33.33%` / `66.67%` grid lines), and **Golden Spiral** (`1618×1000` Fibonacci subdivision dividers + continuous quarter-arc spiral path). Rendered in DOM SVG (`pointer-events: none`) strictly separate from `<canvas>` so exported PNGs never contain guides.
   - **Aspect & Letterbox Frame Preview:** `Full`, `16:9`, `21:9 Cinema`, and `1:1 Square` via `computeLetterboxCrop()`, driving both live viewport letterbox bars and exact aspect-cropped PNG downloads.
   - **Quick Lighting Presets (Solo `/r/` Only):** *Golden Dawn* (`t = 0.255`), *High Noon* (`t = 0.5`), *Amber Dusk* (`t = 0.745`), and *Archlight Night* (`t = 0.02`), strictly locked/disabled on `/w/` shared worlds (`isSharedWorldPath()`).
   - **Clean Postcard Stamp:** `buildPostcardStamp()` + `composeStudioPostcardCanvas()` burning World Name, Habitat/Ring Preset (`Open Ringworld`, `O'Neill Cylinder · 3+3 Windows`, or `O'Neill Cylinder · Continuous`), and AGL Altitude cleanly into exported PNGs when enabled.
   - **Collision-Free Hotkey Guard (`Alt+Shift+9` / `Digit9`):** verified zero collisions across `apps/web/src/`, `packages/ui/src/`, and all open PRs (avoids all 26 occupied `Alt+Shift+A..Z` hotkeys including `Alt+Shift+U` `scenic-tour` and `Alt+Shift+J` `boost-router`, plus bare `Digit1..Digit6` class switches); rejects IME (`isComposing` / `keyCode === 229`), `repeat`, wrong modifiers, editable/Shadow DOM targets, open modals, and `.aw-clean`.
3. **Zero-Overlap Accessible Bottom-Center Dock (`apps/web/src/photo-studio/boot.ts`):**
   - Collapsible bottom-center dock (`bottom: 14px; left: 50%; transform: translateX(-50%)`, `0 px` overlap with `RING`, `COMPASS`, `Share`/`PERFORMANCE`, `Walk|Fly`, and `PRIVACY`).
   - WCAG 2.2 AA (`>= 4.5:1` verified in real Chromium over pure white backdrop), zero `innerHTML`, `#5106`-clean CSS (`body:has(.aw-ui.aw-clean)`, zero `!important`, zero `.aw-ui[hidden]`, ref-counted `<style>` cleanup), `prefers-reduced-motion`, capture-phase `Escape` respecting `!hasOpenModalDialog(doc)` and restoring trigger focus, and full idempotent `stop()`.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`14/14`)
- `biome check apps/web/src/photo-studio/ apps/web/src/flags/photo-studio.ts`: **PASS** (`5` files, `0` errors, `0` warnings)
- `tsc --noEmit` (`apps/web/tsconfig.json` & `tsconfig.node.json`): **PASS** (`0` errors)
- `@arcward/web` Node Vitest (`photo-studio.test.ts`, `bundle-diet.test.ts`, `flags.test.ts`, `flag-hub/catalog.test.ts`): **4/4 files, 15/15 PASS**
- `@arcward/web` Chromium Vitest (`chromium-isolated` `26 ms` & `vitest.copy.config.ts` `19 ms` `photo-studio.browser.test.ts`): **1/1 PASS** (verifying SVG guides, `21:9` & `1:1` PNG exports with exact zero guide leak, Clean Postcard Stamp pixel burn, WCAG 2.2 AA `>= 4.5:1`, capture-phase `Escape` yielding to `<dialog open>`, `.aw-clean`, and idempotent `stop()`)
- `vite build apps/web`: **PASS** (`1,425` modules, `1.24 s`)
