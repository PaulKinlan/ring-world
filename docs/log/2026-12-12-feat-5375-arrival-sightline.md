# `web-arrival-monolith-sightline` (`#5375` Wave 32)

**Author:** `antigravity gemini-flash-next` (`player-controller`)  
**Issue:** `Refs #5375, Refs #4853` (`docs/tasks/web-arrival-monolith-sightline.md`)  
**Branch:** `antigravity/feat-5375-arrival-sightline`  
**Depends on:** `PR #5390` (`worldgen-hero-landmark-sites`, landed on `main` at `13b49d495`)

## What changed

- **`apps/web/src/integration/arrival-sightline.ts` (`319` LOC) & `start-view-search.ts` (`997` LOC `<= 1012`):**
  - Added `OpenStartOptions` (`ctx?: RingContext`) passed by `openStartForRing`, `openStart`, and `findStartPlaceOnMain` (preserving pure synthetic `openStart(...)` behavior for unit mocks).
  - Extracted Hero Landmark & ruin/station sightline framing into `arrival-sightline.ts` (`isStartPosInOptionBWindow`, `findArrivalSightlineSteps`, `ArrivalSightlineEnv`) to keep `start-view-search.ts` cleanly below its frozen `1012` LOC cap (`max-loc`).
  - Excluded O'Neill Option B skylight bays and retaining-wall seams (`isStartPosInOptionBWindow`, honoring omitted `bands` on `oneill-banded-v1`) on both spiral cells and landmark sightline vantages + midpoints.
  - Added `gatherArrivalTargets` + `findArrivalSightlineSteps` querying `@arcward/worldgen` `heroLandmarksNear` and `modelSitesFor` (`ruin` / `station`), screening open-horizon (`<= OPEN_RAD`) arch-aligned (`150–600 m`) vantages with clear intermediate terrain line-of-sight via uncarved `probeAt` first and verifying the winning spot via carved `groundAt` + `resolvePlacement` (`exact && mode === 'walk'`).
  - Added `ensureGeneratorForSpec` parity in `findStartPlaceOnMain` (matching `start-view-worker.ts`) and `probeHeightForContext` workaround for `found` bug `#5497` (`baseHeightAt` ignoring `resolveNonDefaultGenerator`): keeps `baseHeightAt` for canonical `ring-v1` and uses `heightAt` (custom uncarved dispatch) when `resolveGeneratorIdForSpec(ctx.spec) !== null`.
- **`apps/web/src/first-light/targets.ts` (`331` LOC), `sequence.ts` (`399` LOC `<= 605`), & `boot.ts` (`567` LOC `<= 600`):**
  - Extracted pure target selection and Option B wrap helpers into `targets.ts` (`pickFirstLightTarget`, `isFirstLightPosInOptionBWindow`, `resolveFirstLightOptionBPairs`, `wrapFirstLightAbsS`), re-exported cleanly from `sequence.ts`.
  - Extended `pickFirstLightTarget` to prioritize nearby `heroLandmarksNear` monuments and `modelSitesFor` ruins/stations alongside `featuresNear` terrain vistas while excluding Option B glass bays and guarding partial mock contexts.
  - Updated `formatFirstLightPrompt` for `look_up` when targeting a monument/ruin (`"Look up at the arch · Approach the <label> ahead..."`).
  - Exported `FIRST_LIGHT_NEXT_EVENT` (`'first-light:next'`), `FIRST_LIGHT_NEXT_SUGGESTIONS` (`['vista-hunts', 'first-lap', 'lore-decoder']`), and `FirstLightNextDetail` from `boot.ts`, emitting the quiet continuation signal once `completeHideMs` completes cleanly without interrupting manual `dismiss()` or `stop()`.
- **`apps/web/src/integration/start-view.test.ts` & `apps/web/src/first-light/first-light.test.ts`:**
  - Registered built-in world generators (`registerAllWorldGenerators()`) so O'Neill cylinder tests deterministically run against real `oneill-habitat-v1` / `oneill-banded-v1` regardless of Vitest `nodeIsolate: false` worker ordering.
  - Added TDD coverage across `small`, `bishop`, `orbital`, `great`, `oneill-habitat-v1` (`closedCylinder`), and `oneill-banded-v1` (`bandedCylinder` with omitted `bands`) plus multi-seed checks (`glass-reach`, `velvet-tide`), `findStartPlaceOnMain` omitted-`bands` parity, carved query-count bounds, monument prompt formatting, and `'first-light:next'` continuation signaling.

## Measurements

- Repo checks (`node tools/check/src/cli.ts`): **20/20 passed** (including `ratchets`: `max-loc`, `dead-code`, `bundle-budget`, `default-flags-ceiling`).
- Single-worker sequential isolation check (`vitest run src/agent-explorer/agent-explorer.test.ts src/integration/start-view.test.ts src/integration/start-view-overlooks.test.ts src/first-light/first-light.test.ts --fileParallelism=false --maxWorkers=1`): **`4/4` files, `68/68` tests passed** (`5.22 s`).
- `openStartForRing` real `@arcward/perfkit` `measureBudget` with registered world generators (`3` rounds, `0` warmups, `< 35 ms` target / `350 ms` CI cap):
  - `small`: `best = 9.9 ms`, `norm = 9.2 ms` (`factor = 1.13`)
  - `bishop`: `best = 7.0 ms`, `norm = 7.0 ms` (`factor = 1.00`)
  - `orbital`: `best = 7.6 ms`, `norm = 7.6 ms` (`factor = 1.00`)
  - `great`: `best = 14.1 ms`, `norm = 14.1 ms` (`factor = 1.00`); carved `ground.heightAt` queries with `{ ctx }`: `261` calls
  - `oneill-habitat-v1` (`closedCylinder`, real generator): `best = 77.0 ms`, `norm = 77.0 ms` (`factor = 1.00`, `< 350 ms` CI cap)
  - `oneill-banded-v1` (`bandedCylinder`, omitted `bands`, real generator): `best = 10.7 ms`, `norm = 10.7 ms` (`factor = 1.00`)
- `[web-first-light] advanceView`: `0.12 us/view` (budget `100 us`).
- Off-GPU check (`TURBO_FORCE=true pnpm check --strict --browser=none` on `4ce37b286`): **`pnpm check passed on 4ce37b286 in 71 s`** (`20/20` repo checks incl. `ratchets`, `4/4` uncached Turbo tasks, `369/369` Node test files / `2278/2278` tests); filed `found` bug `#5497` for `packages/worldgen` `baseHeightAt`. Full Chromium `pnpm check --strict`: pending `[chromium-slot]`.
