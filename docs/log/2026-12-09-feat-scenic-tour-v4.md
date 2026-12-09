# 2026-12-09 — Scenic Tour v4 (`?flags=scenic-tour`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Related issues:** `Refs #331, Refs #2219`
- **Branch:** `antigravity/feat-scenic-tour-v4`

## What was built

Upgraded `?flags=scenic-tour` strictly inside `apps/web/src/scenic-tour/**` (zero edits to `apps/web/src/flags/scenic-tour.ts`, `packages/core`, `packages/ui`, or `pnpm-lock.yaml`; cold-boot-diet safe; zero new HUD pills):

1. **All 18 Live `@arcward/worldgen` Curated Aerial Routes + Strict Option B Land-Strip & `0.85 * R` Envelope (`routes.ts`, `director.ts`):**
   - Expanded `GENERATOR_TOUR_PROFILES` from 13 to **18** built-in world generators by adding bespoke 5-stop aerial itineraries for `fist-of-god-v1`, `mesa-buttes-v1`, `basalt-columns-v1`, `salt-flats-v1`, and `cloud-forest-v1`.
   - Tightened closed O'Neill cylinder ceiling to `CYLINDER_MAX_H_FRAC = 0.85` across both stop generation and Catmull-Rom spline clamping, normalized even (`6`) & odd (`3`) Option B bands to `3L+3W`, and positioned all 5 stops strictly inside solid habitable Land Strips (`bandPhase in (0.05, 0.49)`, including Stop 2 perched on the Land Strip rim gazing across the 60° star-window toward the 45° solar mirrors).
2. **Curated Aerial Altitude Profiles (`Ridge Skim` | `Vista Cruise` | `High Panorama`), Live Leg Distance/ETA & 1-Click Copy Tour Link (`routes.ts`, `director.ts`, `boot.ts`):**
   - Added 3 altitude profiles (`SCENIC_ALTITUDE_PROFILES`, scales `0.62x`, `1.0x`, `1.55x`, clamped `>= 18 m` AGL and `<= 0.85 * R` in cylinders) with live progress-preserving switching (`setAltitudeProfile`).
   - Added wrap-safe 3D leg distance & scaled ETA computation (`computeScenicLegMetrics`, `formatScenicLegDistance`) surfaced live in `.aw-st-sub` and `ScenicTourSnapshot`.
   - Added `buildScenicTourShareUrl()` and 1-click **Copy Link** (`button[data-action="copy-tour-link"]`, WCAG AAA `#f8fafc` on `#075985`, `opts.copyText` -> Clipboard API -> `execCommand` textarea fallback with `finally` cleanup, `!stopped` guard, polite `aria-live` `[data-st-copy-status]` + reset timer cleared in `stop()`).
3. **Progressive `#5106`-Clean HUD Overlap Prevention & Hygiene (`boot.ts`, `scenic-tour.browser.test.ts`):**
   - Added zero-specificity `body:where(:has(...))` progressive bottom-yield rules clearing bare `.aw-p-audio-captions` (`106px`), `.aw-toast.aw-show` (`112px`), 1-pill captions (`120px`, with toast `168px`), and 2-pill captions (`156px`, with toast `204px`), matching `#3053` (`PR #3076`).
   - Hardened capture-phase `Escape` (`defaultPrevented || repeat || isComposing`), preserved zero `innerHTML`, `forced-colors: active`, `prefers-reduced-motion`, and full `stop()` cleanup.

## Verification

- `node tools/check/src/cli.ts`: **PASS (16/16)**
- `./node_modules/.bin/biome check apps/web/src/scenic-tour/`: **PASS (5 files, 0 issues)**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root apps/web --project node src/scenic-tour/scenic-tour.test.ts src/skeleton/flags.test.ts src/skeleton/bundle-diet.test.ts`: **PASS (3/3 files, 15/15 tests)**
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/scenic-tour/scenic-tour.browser.test.ts`: **PASS (1/1 file, 2/2 tests, 20 ms)** — verifies zero bounding-box overlap against `.aw-oneill-pill`, `.aw-first-light`, `.aw-p-audio-captions` (1 & 2 pills + toggle), and `.aw-toast.aw-show`
- `./node_modules/.bin/vite build apps/web`: **PASS (1,796 modules, 1.16 s)**
