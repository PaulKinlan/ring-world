# Fix: preserve 260 m Hero Portal arrival sightline, gate lore whispers on real movement, and bias first-light targets to walking reach (#6354)

Refs: #6354, #5375, #5374
Tool/Role: `[antigravity wave40-builder]`

## What changed

1. **Preserve bare-ring arrival sightline (`apps/web/src/flags/app-sector-link-landing.ts`):**
   - Return early (`undefined`) when `address.sector === undefined` so `app-sector-link-landing` activates strictly for explicit sector links (`/r/<ring>/<sector>` without coordinates).
   - Previously, `findStartPlace()` + `arrival-sightline.ts` placed bare `/` (`amber-hollow`, `terrainVersion: 2`, `classAtmosphere: true`) facing a curated Hero Portal `260 m` away (`OPEN_START`), and `app-sector-link-landing` immediately overwrote that spawn via a second `setRing` onto a `shore` feature ~`412 km` away (`1,587 m` from the nearest spire, `0` ruins within `1,800 m`) while spawning a redundant `genSectorFeatures` worker and rebuilding terrain on cold boot.

2. **Gate proximity lore auto-study on real movement (`apps/web/src/lore-decoder/site-scan.ts`, `apps/web/src/lore-decoder/boot.ts`):**
   - Moved `ANCHOR_OFFSETS_M[0]` in `site-scan.ts` from `[12, 0]` (`12 m`, inside `LORE_WHISPER_RANGE_M = 45 m`) to `[72, 18]` (`~74.2 m`, outside whisper range yet well inside `INSCRIPTION_DRAW_DISTANCE_M = 180 m`).
   - Added `LORE_WHISPER_MIN_DISPLACEMENT_M = 8` and recorded `bootOriginPos` per `hydrateRing` in `lore-decoder/boot.ts` so `checkProximityWhisper` stays silent until the player moves `>= 8 m` from spawn/ring origin, preventing `+2.7 s` idle auto-decoding (`lore.inscription.studied`) while keeping manual `studyInscription` immediate.

3. **Walking-reach bias in `pickFirstLightTarget` (`apps/web/src/first-light/targets.ts`):**
   - Added `FIRST_LIGHT_WALK_REACH_M = 550` with quadratic `sourceBonus` decay (`reachSourceScale`) and a smooth `walkReachPenalty` beyond `550 m` (matching exact monotone branch-and-bound tile bounds), so distant `~1.6 km` monuments never outrank closer `60–350 m` landmarks, echo sites, or scenic vistas/shores while preserving `<= 550 m` hero landmark priority.

4. **Tests:**
   - Added unit coverage in `apps/web/src/integration/start-view.test.ts`, `apps/web/src/lore-decoder/boot.test.ts`, and `apps/web/src/first-light/first-light.test.ts`.

## Measurements

- Bare `/` cold-boot preload closure (`apps/web/dist` `vite build`): `247,498 B` raw / `87,090 B` gzip9 (`<= 92,000 B` ratchet).
- Targeted Node tests: `start-view.test.ts` (`33/33`), `lore-decoder/boot.test.ts` (`12/12`), `first-light.test.ts` (`12/12`) — `57/57` passed.
