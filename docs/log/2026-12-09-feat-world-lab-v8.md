# 2026-12-09 — World Lab v8 (`?flags=world-lab`): Full 20-Generator Showcase Parity, 6 Category Chips & `#3053`/`#3088` HUD Yield

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-world-lab-v8`
- **Issue:** Refs `#2219`

## Summary

Strictly inside `packages/ui/src/panels/world-lab/**` + `apps/web/src/world-lab/**` (zero edits to `packages/ui/src/{index,mount,style,types}.ts`, `apps/web/src/flags/world-lab.ts`, `packages/core`, `flag-hub/`, or `pnpm-lock.yaml`; cold-boot-diet safe; zero new HUD pills):

1. **Full `20`-Generator Showcase Parity (`types.ts`, `panel.ts`, `boot.test.ts`):**
   - Expanded `WORLD_LAB_DEFAULT_GENERATORS` (`16 -> 20`) and `WORLD_LAB_SHOWCASE_CARDS` (`14 -> 20`) for 1:1 parity across all 20 built-in `@arcward/worldgen` generators, adding rich showcase cards for `ring-v1` ("Classic Ringworld"), `archipelago-v1` ("Volcanic Archipelago"), `salt-flats-v1` ("Salar Salt Flats"), `cloud-forest-v1` ("Tepui Cloud Forest"), `badlands-hoodoos-v1` ("Painted Badlands & Hoodoos"), and `glacial-lagoons-v1` ("Iceberg Glacial Lagoons").
   - Annotated every showcase card with curated zero-HUD `pairingFlags` verified live on `origin/main` (searchable via the Showcase Searchbox, surfaced as `data-showcase-pairings` / `title`, and optionally appended via `buildShowcaseCardUrl(..., { includePairings: true })`).
2. **6 Curated Category Filter Chips (`types.ts`, `panel.ts`):**
   - Partitioned all 20 showcase cards cleanly across `All (20)`, `Habitats (3)`, `Oceans & Ice (5)`, `Peaks & Canyons (5)`, `Arid & Volcanic (4)`, and `Lush & Wetlands (3)` alongside the Searchbox, `aria-live="polite"` match count, and per-card `Copy Link`.
3. **`#3053`/`#3088` HUD-Yield Guards & `1440×900` Chromium Check (`panel.ts`, `panel.browser.test.ts`):**
   - Added `#5106`-clean `:where(body:has(...))` `max-height` guards on `dialog.aw-worldlab-dialog` clearing `.aw-oneill-pill`, `.aw-first-light`, progressive 1-/2-line `.aw-p-audio-captions`, and `.aw-toast.aw-show` (zero `!important`, zero `.aw-ui[hidden]`).
   - Added `await page.viewport(1440, 900)` + bounding-box zero-overlap assertions in `panel.browser.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: **16/16 PASS**
- `biome check packages/ui/src/panels/world-lab/ apps/web/src/world-lab/`: **7 files, 0 errors, 0 warnings**
- `tsc -p packages/ui/tsconfig.json --noEmit`, `apps/web/tsconfig.json --noEmit`, `apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/ui` Node Vitest `src/panels/world-lab/panel.test.ts`: **1/1 file, 4/4 tests PASS (`4 ms`)**
- `@arcward/web` Node Vitest `src/world-lab/boot.test.ts`, `src/skeleton/bundle-diet.test.ts`, `src/flag-hub/catalog.test.ts`, `src/skeleton/flags.test.ts`: **4/4 files, 13/13 tests PASS (`2.06 s`)**
- `vite build apps/web`: **PASS (`1,826` modules, `1.73 s`)**
