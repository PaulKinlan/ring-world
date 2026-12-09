# 2026-12-09 — Photo Studio v2: Horizon Crosshair Guide, 5 Solar Lighting Presets & Rich Optional Metadata Stamp

**Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)  
**Branch:** `antigravity/feat-photo-studio-v2`  
**Scope:** Strictly inside `apps/web/src/photo-studio/**` + this log (zero edits to `apps/web/src/flags/photo-studio.ts`, `living-explore/`, `flag-hub/`, `world-lab/`, `expedition-journal/`, `packages/ui/`, `packages/core`, or `pnpm-lock.yaml`; cold-boot-diet safe; ZERO new HUD pills).

## What Changed

1. **4-Mode Composition Grid Selector + Explicit SVG Visibility Hygiene (`model.ts`, `boot.ts`):**
   - Added `horizon-crosshair` (*Horizon Crosshair*) alongside *Off*, *Rule of Thirds*, and *Golden Spiral*: `pointer-events: none` SVG reticle with level arms, plumb axis, quarter ticks, and center circle (`data-guide-svg="horizon-crosshair"`, excluded from raw Canvas2D PNG capture).
   - Hardened SVG visibility across all three guide SVGs via `setSvgVisibility(svg, visible)` toggling BOTH `[hidden]` and explicit SVG `display="none"` (`getComputedStyle(svg).display === 'none'` verified in Chromium).
2. **5 One-Click Solar Lighting Presets (`model.ts`, `boot.ts`):**
   - Expanded `PHOTO_STUDIO_LIGHTING_PRESETS` with **Twilight** (`twilight`, `dayFraction: 0.785` — blue-hour Belt of Venus / noctilucent / habitat-lights sweet spot) alongside **Dawn** (`golden-dawn`), **High Noon** (`high-noon`), **Golden Hour** (`amber-dusk`), and **Archlight** (`archlight-night`), keeping AG3 `/w/` shared-world lock intact.
3. **Optional Postcard Metadata Stamp Toggle (`role="switch"`, default OFF) with Rich Telemetry (`model.ts`, `boot.ts`):**
   - Metadata Stamp switch now defaults to **OFF** (`aria-checked="false"`), keeping raw PNG exports pure by default.
   - When toggled **ON**, Canvas2D stamps a clean translucent bottom-left typographic caption (`World Name` + `Habitat · Generator · Altitude [· O'Neill g(h)] · HH:MM LT`), using live `tAt()` / active lighting preset solar time and exact `g(h) = g_surface * max(0, 1 - h / R)` on closed O'Neill cylinders — strictly zero `innerHTML`.
4. **Tests (`photo-studio.test.ts`, `photo-studio.browser.test.ts`):**
   - Verified all 4 guides + Chromium computed `display === 'none'` hygiene, all 5 lighting presets, default OFF Metadata Stamp switch, rich Canvas2D stamp metadata (`Alpine Fjord`, `O'Neill g(h)`, `18:50 LT`), zero SVG guide bleed into exported PNGs, WCAG 2.2 AA `>= 4.5:1`, `Alt+Shift+9`, capture-phase `Escape`, and idempotent `stop()`.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`15/15` incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`)
- `biome check apps/web/src/photo-studio/`: **PASS** (`4` files, `0` issues)
- `tsc --noEmit` (`apps/web/tsconfig.json` & `tsconfig.node.json`): **PASS** (`0` errors)
- `@arcward/web` Node Vitest (`photo-studio/`, `skeleton/bundle-diet.test.ts`, `flag-hub/catalog.test.ts`, `skeleton/flags.test.ts`): **4/4 files, 16/16 PASS** (`1.50 s`)
- `@arcward/web` Chromium Vitest (`chromium-isolated` `src/photo-studio/photo-studio.browser.test.ts`): **1/1 PASS** (`28 ms`, all 4 SVG guides + computed `display === 'none'` hygiene, 5 lighting presets, default OFF Metadata Stamp switch, rich stamped Canvas2D PNG, zero guide leak, WCAG 2.2 AA `>= 4.5:1`)
- `vite build apps/web`: **PASS** (`1,557` modules, `1.02 s`)
