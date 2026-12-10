# Fast Travel v4 (`?flags=fast-travel`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-fast-travel-v4`
- **Refs:** `#331`, `#2219` (Wave 800 assignment `#4463`)

## What Changed
1. **Curated `20+` Generator Destinations & Biome Category Explorer (`apps/web/src/fast-travel/model.ts`, `boot.ts`):**
   - Added 3 curated aerial/ground destinations each for `badlands-hoodoos-v1` ("Painted Badlands & Hoodoos") and `glacial-lagoons-v1` ("Iceberg Glacial Lagoons"), bringing `GENERATOR_CURATED_SPOTS` and `FAST_TRAVEL_GENERATOR_CATALOG` to full `20/20` built-in coverage with future-proof title-cased fallback for `22+` generators (`getFastTravelGeneratorMeta`).
   - Added 6 biome Category Filter Chips (`All | Habitats | Oceans & Ice | Peaks & Canyons | Arid & Volcanic | Lush & Wetlands`), cursor-safe `role="searchbox"` + `Clear` button, and `aria-live="polite"` match count composing cleanly alongside Paste & Go and nearby terrain waypoints.
2. **Recent Jumps Breadcrumb + O'Neill Option B Strip Quick-Warp (`model.ts`, `boot.ts`):**
   - Added compact Recent Jumps Breadcrumb bar (`FAST_TRAVEL_MAX_BREADCRUMB = 5`) with 1-click **Jump Back** chips (`jumpBackTo(historyId)`).
   - Added `buildOneillAxisVistaShortcut` (`Axis Vista (0.85 R)`) alongside O'Neill Option B `Land Strip 1/3..3/3` (normalizing even `6` & odd `3` bands -> `3L+3W`, nadir snapped off glass strips, altitude strictly `<= 0.85 * R`).
3. **Zero HUD Overlap & `17/17` `pr-quality-guards` Compliance (`boot.ts`, `fast-travel.browser.test.ts`):**
   - Exported `#5106`-clean `FAST_TRAVEL_CSS` (zero `!important`, zero nested `:has()`), equal-specificity `:where(body:has(...))` progressive `dialog.aw-ft-dialog` clearance with `:not(:empty)` on dormant `.aw-p-audio-captions`, and full `@media (forced-colors: active)` `ButtonFace`/`ButtonText`/`Highlight` state specificity.
   - Pinned real Chromium `await page.viewport(1440, 900)` `0 px` bounding-box overlap test against `.aw-oneill-pill`, `.aw-first-light`, 2-row `.aw-p-audio-captions`, and `.aw-toast.aw-show`.

## Verification
- `biome check apps/web/src/fast-travel/`: PASS (0 issues)
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: PASS (0 errors)
- `node tools/check/src/cli.ts`: 0 issues in `apps/web/src/fast-travel/`
- `@arcward/web` Node Vitest (`fast-travel`, `flags`, `bundle-diet`): PASS
- `@arcward/web` real Chromium (`--project chromium-isolated src/fast-travel/fast-travel.browser.test.ts` at `1440×900`): PASS
- `vite build apps/web`: PASS
