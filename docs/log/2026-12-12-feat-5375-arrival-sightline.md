# `web-arrival-monolith-sightline` (`#5375` Wave 32)

**Author:** `antigravity gemini-flash-next` (`player-controller`)  
**Issue:** `Refs #5375, Refs #4853` (`docs/tasks/web-arrival-monolith-sightline.md`)  
**Branch:** `antigravity/feat-5375-arrival-sightline`  
**Depends on:** `PR #5390` (`worldgen-hero-landmark-sites`, landed on `main` at `13b49d495`)

## What changed

- **`apps/web/src/integration/start-view-search.ts`:**
  - Added `OpenStartOptions` (`ctx?: RingContext`) passed by both `openStartForRing` and `findStartPlaceOnMain` (preserving pure synthetic `openStart(...)` behavior for unit mocks).
  - Added O'Neill Option B skylight bay & retaining-wall exclusion (`isStartPosInOptionBWindow`, honoring omitted `bands` on `oneill-banded-v1`) on both spiral cells and landmark sightline vantages + midpoints.
  - Added `gatherArrivalTargets` + `findArrivalSightlineSteps` querying `@arcward/worldgen` `heroLandmarksNear` and `modelSitesFor` (`ruin` / `station`), screening open-horizon (`<= OPEN_RAD`) arch-aligned (`150–600 m`) vantages with clear intermediate terrain line-of-sight via uncarved `probeAt` first and verifying the winning spot via carved `groundAt` + `resolvePlacement` (`exact && mode === 'walk'`).
- **`apps/web/src/first-light/sequence.ts` & `boot.ts`:**
  - Extended `pickFirstLightTarget` to prioritize nearby `heroLandmarksNear` monuments and `modelSitesFor` ruins/stations alongside `featuresNear` terrain vistas while excluding Option B glass bays and guarding partial mock contexts.
  - Updated `formatFirstLightPrompt` for `look_up` when targeting a monument/ruin (`"Look up at the arch · Approach the <label> ahead..."`).
  - Exported `FIRST_LIGHT_NEXT_EVENT` (`'first-light:next'`), `FIRST_LIGHT_NEXT_SUGGESTIONS` (`['vista-hunts', 'first-lap', 'lore-decoder']`), and `FirstLightNextDetail` from `boot.ts`, emitting the quiet continuation signal once `completeHideMs` completes cleanly without interrupting manual `dismiss()` or `stop()`.
- **`apps/web/src/integration/start-view.test.ts` & `apps/web/src/first-light/first-light.test.ts`:**
  - Added TDD coverage across `small`, `bishop`, `orbital`, `great`, `oneill-habitat-v1` (`closedCylinder`), and `oneill-banded-v1` (`bandedCylinder` with omitted `bands`) plus multi-seed checks (`glass-reach`, `velvet-tide`), carved query-count bounds, monument prompt formatting, and `'first-light:next'` continuation signaling.

## Measurements

- `pnpm --filter @arcward/web exec vitest run src/integration/start-view.test.ts src/integration/start-view-overlooks.test.ts src/first-light/first-light.test.ts`: **`3/3` files, `58/58` tests passed** (`9.77 s`).
- `openStartForRing` real `@arcward/perfkit` `measureBudget` (`3` rounds, `0` warmups, `< 35 ms` budget / `350 ms` CI cap):
  - `small`: `best = 13.4 ms`, `norm = 13.3 ms` (`factor = 1.01`)
  - `bishop`: `best = 15.9 ms`, `norm = 15.9 ms` (`factor = 1.00`)
  - `orbital`: `best = 10.3 ms`, `norm = 1.7 ms` (`factor = 6.00`)
  - `great`: `best = 18.9 ms`, `norm = 12.2 ms` (openStartForRing) / `72.7 ms`, `norm = 39.8 ms` (`arrival-sightline`, `factor = 4.28`); carved `ground.heightAt` queries with `{ ctx }`: `261` calls
  - `oneill-habitat-v1` (`closedCylinder`): `best = 8.5 ms`, `norm = 5.8 ms` (`factor = 1.46`)
  - `oneill-banded-v1` (`bandedCylinder`, omitted `bands`): `best = 8.4 ms`, `norm = 8.4 ms` (`factor = 1.00`)
- `[web-first-light] advanceView`: `0.14 us/view` (budget `100 us`).
- Off-GPU check (`TURBO_FORCE=true pnpm check --strict --browser=none`) & full Chromium `pnpm check --strict`: pending Draft PR creation & `[chromium-slot]`.
