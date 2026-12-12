---
id: web-arrival-monolith-sightline
title: "Frame bare-ring arrival and First Light prompts toward a visible monolith or ruin"
milestone: M3
wave: 32
package: apps/web
owns:
  - apps/web/src/integration/start-view-search.ts
  - apps/web/src/integration/start-view.test.ts
  - apps/web/src/first-light/**
depends_on: [m1-integration, worldgen-model-sites, worldgen-hero-landmark-sites]
critical_path: true
size: M
design: [20-core-loop.md, 28-lore-and-discovery.md, 31-onboarding.md, 36-oneill-cylinders.md]
---

## Goal

Eliminate empty-meadow starts on bare `/` and `/r/<ring>` by guiding `openStartForRing` (`start-view-search.ts`) and `pickFirstLightTarget` (`first-light/sequence.ts`) to place players on a dry, open-horizon vantage `150–600 m` facing an existing nearby `nearestHeroLandmark` monolith/portal/spire or `modelSitesFor` ruin/station cluster (when no explicit sector/coordinate/`look=` link override is given), and evolving `first-light`'s 1-line curiosity cue to pull toward that monument before handing off quietly to ongoing discovery goals.

## Consumes

- `nearestHeroLandmark`, `heroLandmarksNear`, `modelSitesFor`, `featuresNear`, `heightAt` (`@arcward/worldgen`)
- `openStartForRing`, `openStartSteps`, `applyStartView`, `START_PITCH_RAD` (`apps/web/src/integration/start-view-search.ts`)
- `pickFirstLightTarget`, `createFirstLightState`, `formatFirstLightPrompt` (`apps/web/src/first-light/sequence.ts`)

## Produces

- Updated `openStartForRing` / `openStartSteps` in `apps/web/src/integration/start-view-search.ts`: prefers dry open-horizon overlooks within `150–600 m` facing a deterministic monolith or ruin site (within `< 35 ms` search budget, never submerged, never in O'Neill Option B skylight strips, honoring explicit link coordinates/`look=`).
- Updated `pickFirstLightTarget` in `apps/web/src/first-light/sequence.ts` & `apps/web/src/first-light/boot.ts`: prioritizes nearby monolith/ruin sightlines alongside terrain ridges/waterfalls and transitions smoothly past `COMPLETE_AUTO_HIDE_MS` into a quiet optional continuation signal (`first-light:next` event).

## Steps

1. Write deterministic arrival & sightline tests first in `apps/web/src/integration/start-view.test.ts` and `apps/web/src/first-light/first-light.test.ts` verifying:
   - Bare arrival across `small`, `bishop`, `orbital`, `great`, `oneill-habitat-v1`, and `oneill-banded-v1` (with omitted `bands`!) lands on walkable dry ground (`heightAt > water`, `slope <= walkable`) with yaw pointing within `±20°` of a monolith or ruin `150–600 m` ahead while keeping the arch visible (`OPEN_RAD` clear).
   - `openStartForRing` completes well within its CPU budget (`@arcward/perfkit` `measureBudget`, `10x` ceiling in tests).
   - Explicit `/r/<ring>/<sector>` and `?look=` coordinates remain untouched.
   - `first-light` stays zero-modal, zero-overlap, `.aw-clean` invisible, and emits a clean follow-on signal for `vista-hunts` / `first-lap` / `lore-decoder`.
2. Update `start-view-search.ts` to query `heroLandmarksNear` + `modelSitesFor` within the spiral search neighborhood and score open-horizon vantages `150–600 m` facing those landmarks cleanly without expanding worst-case frame time.
3. Update `apps/web/src/first-light/sequence.ts` & `boot.ts` to incorporate `nearestHeroLandmark` / `modelSitesFor` in `pickFirstLightTarget` and surface gentle discovery framing ("Look up at the arch · Approach the monolith ahead").

## Definition of done

- `apps/web/src/integration/start-view.test.ts` and `apps/web/src/first-light/*.test.ts` + `pnpm check --strict` pass on Chromium.
- `openStartForRing` worker latency budget measured and recorded in `docs/log/`.
- Works identically on open rings and closed O'Neill cylinders (`ends: 'caps'`).

## Out of scope

- Changing `SKELETON_DEFAULT_FLAGS` (`web-quiet-wonder-core-graduation`).
- Changing GLB asset geometry (`packages/render/src/hero-landmarks/` or `assets/models/`).
