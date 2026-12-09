# 2026-12-09 — Scenic Tour v3: Generator-Specific Curated Tours, O'Neill 3+3 Banded Flythrough & Tour Pace Selector (`?flags=scenic-tour`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Related issues:** `Refs #331`, `Refs #2219`
- **Branch:** `antigravity/feat-scenic-tour-v3`

## What was built

Upgraded `?flags=scenic-tour` strictly inside `apps/web/src/scenic-tour/**` (zero edits to `apps/web/src/flags/scenic-tour.ts`, `packages/core`, `packages/sim/`, or other HUD modules; zero new HUD pills; preserved `#2830`'s exact `.aw-st-root` `bottom: 68px` and active audio-captions `bottom: 106px` placement byte-for-byte):

1. **Generator-Aware Curated Flight Tour Itineraries (`routes.ts`):**
   - Expanded `GENERATOR_TOUR_PROFILES` to cover all **13** built-in pluggable world generators (all 11 live + `karst-towers-v1` and `braided-delta-v1`), adding bespoke 5-stop itineraries, AGL profiles, and captions for `desert-dunes-v1`, `glacial-icecap-v1`, `karst-towers-v1`, `braided-delta-v1`, `oneill-habitat-v1`, and `oneill-banded-v1` (with graceful fallback for any future generator ID).
   - Upgraded `buildOneillRoute()` with a dedicated **O'Neill 3+3 Banded Flythrough** (normalizing both even `bands: 6` and odd `bands: 3` -> `3L+3W` pairs): *Land Strip Overlook* -> *Aerial Window & 45° Mirror Vista* -> *High Zero-G Axis Panorama* (`<= 0.86 * R`) -> *End-Cap Basin Approach* (`|u| <= 0.42 * W`) -> *Opposite Land Strip Ridge* (landing squarely on the opposite habitable land strip center).
2. **Tour Pace Selector (`Calm | Scenic | Brisk`) (`director.ts`, `boot.ts`):**
   - Added `SCENIC_TOUR_PACES` (`calm: 0.6×`, `scenic: 1.0×`, `brisk: 1.75×`), `director.setPace()`, `controller.pace` / `controller.setPace()`, and a compact accessible `role="group" aria-label="Tour pace"` pill selector inside `.aw-st-bar`, announcing active pace & stops via `aria-live="polite"`.
   - Zero `innerHTML`, WCAG 2.2 AA (`>= 4.5:1`), `forced-colors: active`, `prefers-reduced-motion`, `#5106`-clean CSS, capture-phase `Escape`, and full idempotent `stop()` teardown.

## Verification

- `node tools/check/src/cli.ts`: **PASS (16/16 incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `test-hygiene`)**
- `./node_modules/.bin/biome check apps/web/src/scenic-tour/`: **PASS (5 files, 0 issues)**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root apps/web --project node src/scenic-tour/scenic-tour.test.ts src/skeleton/bundle-diet.test.ts src/skeleton/flags.test.ts src/flag-hub/catalog.test.ts`: **PASS**
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/scenic-tour/scenic-tour.browser.test.ts`: **PASS**
- `./node_modules/.bin/vite build apps/web`: **PASS**
