# 2026-12-09 — Live Ringworld Orbital & O'Neill Cross-Section Mini-Map (`?flags=ring-minimap`)

**Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)  
**Branch:** `antigravity/feat-web-ring-minimap`  
**Scope:** Strictly inside `apps/web/src/ring-minimap/**`, `apps/web/src/flags/ring-minimap.ts`, and this log (zero edits to `photo-studio/`, `living-explore/`, `world-lab/`, `controls-guide/`, `mcp-connect/`, `flag-hub/`, `packages/ui/`, `packages/core`, or `pnpm-lock.yaml`; cold-boot-diet safe).

## What Was Built

1. **Cold-Boot-Diet-Safe Lazy Flag (`apps/web/src/flags/ring-minimap.ts`):**
   - Zero eager heavy workspace imports (`bundle-diet.test.ts` 3/3 PASS); dynamically loads `../ring-minimap/boot.ts` inside `apply()` with full idempotent teardown.
2. **Pure Orbital & O'Neill Cross-Section Math + Zero-`innerHTML` SVG Diagram (`apps/web/src/ring-minimap/diagram.ts`):**
   - **Open Ringworlds (`ends !== 'caps'`):** circular orbital ring map plotting live azimuth `s / C`, 24 live daylight / twilight terminator / shadow-square night arc segments sampled via `tAt()`, central star emblem, and cross-width rim-wall indicator bar (`-W/2 .. +W/2`).
   - **O'Neill Cylinders (`ends === 'caps'`):** circular cylinder barrel cross-section rendering continuous Option A land OR exact alternating `60°` emerald land strips & translucent cyan window strips (`bands: 6`, matching `#3109`'s `floor(f * bands) % 2`), live radial player dot + tether moving smoothly inward toward the `0g` central axis as `h -> R`, `0.5 R` reference ring, and axial end-cap progress bar (`-W/2 .. +W/2`).
   - **Collision-Free Hotkey Guard (`Alt+Shift+5` / `Digit5`):** zero collisions across `apps/web/src/` and `packages/ui/src/`; guards bare `Digit5` (instant class switch), `Shift+5`, IME (`isComposing` / `keyCode === 229`), `repeat`, editable/Shadow DOM targets, open modals, and Clean View `.aw-clean`.
3. **Zero-Overlap Accessible Widget (`apps/web/src/ring-minimap/boot.ts`):**
   - Docked at `top: 170px; right: 14px` (cleanly clearing `Share | Saved`, `PERFORMANCE`, `COMPASS`, `RING`, `Walk|Fly`, `TIME`, `PRIVACY`, and `Explore Modes` with `0 px` overlap).
   - Updates smoothly at `4 Hz` (`250 ms`) and immediately on `app.onRingChange` (`update.spec`).
   - WCAG 2.2 AA (`>= 4.5:1` computed contrast over pure white sky backdrop), zero `innerHTML`, `#5106`-clean CSS (`body:has(.aw-ui.aw-clean)`, zero `!important`, zero `.aw-ui[hidden]`, ref-counted `<style>` cleanup), capture-phase `Escape` respecting `!hasOpenModalDialog(doc)` and restoring trigger focus, `prefers-reduced-motion`, and full idempotent `stop()`.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`14/14`)
- `biome check apps/web/src/ring-minimap/ apps/web/src/flags/ring-minimap.ts`: **PASS** (`5` files, `0` errors, `0` warnings)
- `tsc --noEmit` (`apps/web/tsconfig.json` & `tsconfig.node.json`): **PASS** (`0` errors)
- `@arcward/web` Node Vitest (`ring-minimap`, `bundle-diet`, `flags`, `flag-hub/catalog`): **4/4 files, 15/15 PASS**
- `@arcward/web` Chromium Vitest (`chromium-isolated` `10 ms` & `vitest.copy.config.ts` `11 ms` `ring-minimap.browser.test.ts`): **1/1 PASS** (24 orbital terminator arcs, live switch to Option B 3+3 strips, exact `(80.00, 80.00)` `0g` axis dot, WCAG 2.2 AA `>= 4.5:1`, capture-phase `Escape` yielding to `<dialog open>`, `.aw-clean`, idempotent `stop()`)
- `vite build apps/web`: **PASS** (`1,439` modules, `901 ms`)
