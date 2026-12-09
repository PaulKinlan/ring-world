# 2026-12-09 — Scenic Tour v2: O'Neill Cylinder Interior Flythrough & Pluggable Generator Profiles (`?flags=scenic-tour`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
- **Branch:** `antigravity/feat-scenic-tour-v2`
- **Scope:** Strictly inside `apps/web/src/scenic-tour/**` + this log (zero edits to `apps/web/src/flags/scenic-tour.ts`, `oneill-cylinder/`, `world-lab/`, `flag-hub/`, `living-explore/`, `packages/core`, or `pnpm-lock.yaml`; cold-boot-diet safe; zero new HUD pills).

## What changed

1. **O'Neill Cylinder Interior Showcase Tour (`routes.ts`, `director.ts`):**
   - Fixed `classifyScenicWorldKind` & `buildOneillRoute` to recognize both even (`bands: 6`) and odd (`bands: 3`) Option B band counts (`stripCount = bands % 2 === 0 ? bands : bands * 2`).
   - Enforced strict cylinder-interior aerial safety bounds (`h <= 0.86 * R`, `|u| <= 0.42 * W`) across all 5 stops (*Land-Strip Valley Glide*, *Window Strip & 45° Mirror* / *Curved Valley Panorama*, *Zero-G Axial Core Drift* at `0.82 * R`, *End-Cap Dome Approach*, *Panoramic Cylinder Sweep*) AND inside Catmull-Rom `interpolateTourPose` so spline overshoot never clips cylinder walls or end-cap domes.
2. **Pluggable World-Generator Tour Profiles (`routes.ts`, `boot.ts`):**
   - Added `getScenicGeneratorProfile()` tailoring stop altitudes, titles, and narrative captions for `ring-v1` (100% backward compatible), `archipelago-v1`, `canyon-rift-v1`, `alpine-fjord-v1`, `terraced-garden-v1`, `volcanic-caldera-v1`, `coral-atoll-v1`, plus graceful dynamic fallback for any future registered generator.
   - Included `title` & `generatorId` on `arcward:scenic-tour-status` event detail.
3. **Tests (`scenic-tour.test.ts`):**
   - Pinned Option B `bands: 3` & `bands: 6` classification, strict `h <= 0.86 * R` and `|u| <= 0.42 * W` bounds across all stops and 160 spline transit steps, and generator-specific tour profiles + unknown generator fallback.

## Verification

- `node tools/check/src/cli.ts`: PASS (15/15 incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `layers`, `exports`, `content-manifest`).
- `biome check apps/web/src/scenic-tour/`: PASS (5 files, 0 issues).
- `tsc --noEmit` (`apps/web/tsconfig.json` & `tsconfig.node.json`): PASS (0 errors).
- `@arcward/web` Node Vitest (`scenic-tour.test.ts`, `flag-hub/catalog.test.ts`, `skeleton/flags.test.ts`, `skeleton/bundle-diet.test.ts`): PASS (4/4 files, 17/17 tests, 2.00 s).
- `pnpm --filter @arcward/web exec vite build`: PASS (1,533 modules, 1.13 s).

