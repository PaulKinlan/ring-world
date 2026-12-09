# 2026-12-09 — Fast Travel v3 (`?flags=fast-travel`): Generator-Specific Curated Destinations & Deep-Link / Coordinate Importer

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Related issues:** `Refs #331`, `Refs #2219`
- **Branch:** `antigravity/feat-fast-travel-v3`

## What was built

Upgraded `?flags=fast-travel` strictly inside `apps/web/src/fast-travel/**` (zero edits to `apps/web/src/flags/fast-travel.ts`, `packages/worldgen/`, `packages/sim/`, `packages/core`, or other HUD modules; cold-boot-diet safe; ZERO new HUD pills; preserves `.aw-ft-host` `left: 14px; top: 50%` & `Alt+Shift+2` shortcut byte-for-byte):

1. **Generator-Specific Curated Destinations (`model.ts`, `boot.ts`):**
   - Added `GENERATOR_CURATED_SPOTS` & `buildGeneratorCuratedDestinations()` providing **3 tailored named destinations for every one of all 18 built-in generators** (`ring-v1`, `oneill-habitat-v1`, `oneill-banded-v1`, `archipelago-v1`, `canyon-rift-v1`, `alpine-fjord-v1`, `terraced-garden-v1`, `volcanic-caldera-v1`, `coral-atoll-v1`, `desert-dunes-v1`, `glacial-icecap-v1`, `fist-of-god-v1`, `karst-towers-v1`, `braided-delta-v1`, `mesa-buttes-v1`, `basalt-columns-v1`, `salt-flats-v1`, `cloud-forest-v1`) plus graceful fallback for unknown IDs.
   - Automatically snaps circumferential positions onto habitable Land Strips on O'Neill Option B cylinders (`bands: 6` & `bands: 3` -> `3L+3W`) and clamps altitudes strictly `<= 0.85 * R` on closed cylinders.
   - Rendered in `[data-ft-section="curated"]` inside existing `dialog.aw-ft-dialog` with 1-click **Warp** buttons.
2. **Paste & Go Coordinate / Deep-Link Importer (`model.ts`, `boot.ts`):**
   - Added `parseFastTravelImport()` & `ctrl.importAndWarp()` parsing `?s=...&u=...&alt=...` URLs, canonical `/r/...` & `/w/...` `@arcward/address` share links, named coordinates (`s=12.5km, u=600m, alt=250m`), and positional coordinates (`4800, -300`).
   - Enforces O'Neill Option B window-strip guard (`guardOneillWarpTarget`) and closed-cylinder `<= 0.85 * R` ceiling clamp, preserves exact imported altitude (`applyProfile: false` bug fixed cleanly), and announces errors, nudges, and ceiling clamps via `aria-live="polite"`.
   - Zero `innerHTML`, WCAG 2.2 AA, `@media (forced-colors: active)`, `#5106`-clean CSS, capture-phase `Escape`, and full idempotent `stop()`.

## Verification

- `node tools/check/src/cli.ts`: **PASS (16/16 incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `test-hygiene`)**
- `./node_modules/.bin/biome check apps/web/src/fast-travel/`: **PASS (4 files, 0 issues)**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root apps/web --project node src/fast-travel/fast-travel.test.ts src/skeleton/bundle-diet.test.ts src/skeleton/flags.test.ts src/flag-hub/catalog.test.ts`: **PASS (4/4 files, 22/22 tests, `969 ms`)**
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/fast-travel/fast-travel.browser.test.ts`: **PASS (1/1 file, 1/1 test, `29 ms`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`1,743` modules, `1.61 s`)**
