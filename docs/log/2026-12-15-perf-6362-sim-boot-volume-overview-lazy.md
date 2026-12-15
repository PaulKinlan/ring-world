# Log: perf(sim,web) lazy-load worldgen volume in digging & survey and expand WORLDGEN_OPTIN_SHARED_GROUP (#6362)

- **Branch:** `antigravity/perf-6362-sim-boot-volume-overview-lazy` (from `origin/main@9b0adf750`)
- **Issue:** `#6362` (follow-up to `#6350` / `PR #6351`, `#5374`)
- **Role:** `[antigravity m4-bundle]`

## Baseline (`origin/main@9b0adf750`)

- `sim-boot` static closure (`8` chunks): `680,275 B` raw / `262,544 B` gz (`bench:lifecycle`: `581.7` vs baseline `664.3 KiB`, `coldParseMs=8.927`, `8.4265 ms` mean)
  - `worldgen-shared`: `172,020 B` raw / `66,776 B` gz
  - `layers`: `202,475 B` raw / `80,858 B` gz
  - `sim-shared`: `154,082 B` raw / `55,664 B` gz
  - `core-shared`: `74,073 B` raw / `30,152 B` gz
  - `sim-boot` entry: `44,702 B` raw / `15,579 B` gz
  - `audio-light-shared`: `32,077 B` raw / `12,897 B` gz

## Changes

1. **Zero-worldgen digging core & lazy worker sideband (`packages/sim/src/digging/*`, `core/systems-core.ts`, `worker.ts`):**
   - Split zero-worldgen `digging/runtime-core.ts` (`DIGGING_FLAG`, `digRuntimes`, `diggingEnabled`, `peekDiggingState`, `getActiveDigVolume`, `runDiggingTick`) and `digging/system-core.ts` (`system` imported by `packages/sim/src/core/systems-core.ts`).
   - Updated `digging/state.ts` to register `syncDiggingWorldTick` and `raycastVolume` lazily once digging state/ops load while keeping all existing `digging/system.ts` & `digging/public.ts` exports intact.
   - Extracted `digging/worker-port.ts` (`DiggingWorkerPortSession`) behind zero-worldgen `digging/worker-port-lazy.ts` (`createLazyDiggingPortHost`) so `packages/sim/src/worker.ts` (`1058` LOC <= `1198` cap) never statically imports `digging/{state,system,edit-log,worker-relay}` or `@arcward/worldgen` volume types/code.
2. **Decoupled survey volume raycast (`packages/sim/src/survey/volume-raycast-hook.ts`, `survey/survey.ts`, `survey/system.ts`):**
   - `survey/system.ts` reads `getActiveDigVolume` from `../digging/runtime-core.ts` (zero worldgen).
   - `survey/survey.ts` delegates edited-volume raycasts via `getSurveyVolumeRaycast()` (`volume-raycast-hook.ts`), registered by `digging/state.ts` at module load, preserving synchronous `surveyView` / `surveyViewWithHit` without pulling `worldgen/src/volume/*`. Note: `overview/overview.ts` (`overviewTexelCoords`, `sampleCoarse`) remains in `worldgen-shared` because `generators/cylinder-generator.ts` already imports `overviewTexelCoords`, so isolating `overview` separately would create a static `worldgen-shared -> worldgen-optin-shared` edge.
3. **Worker chunk isolation (`apps/web/vite.config.ts`, `vite.config.test.ts`):**
   - Added `digging` (excluding `runtime-core.ts`, `system-core.ts`, `worker-port-lazy.ts`, `excavation.ts`) to `SIM_OPTIN_SHARED_GROUP`.
   - Expanded worker-only `WORLDGEN_OPTIN_SHARED_GROUP` (`priority: 8`) to isolate `volume|transit|faults|groves|hull|journeys|telescope` alongside `ecology|features|life/tree-of-life` out of `worldgen-shared`.
   - Updated `apps/web/vite.config.test.ts` with `digging/*` opt-in placement and `worldgen/src/{volume,transit}/` forbidden-source assertions on `sim-boot`.

## Measurements (`apps/web/dist`)

- **`sim-boot` static closure (`8` chunks): `595,702 B` raw / `231,013 B` gz** (**`-84,573 B` raw / `-31,531 B` gz**, `-12.4%` raw / `-12.0%` gz vs `origin/main@9b0adf750`; **`-284,075 B` raw / `-106,802 B` gz** cumulative with `#6350`)
  - `worldgen-shared`: `102,343 B` raw / `39,844 B` gz (`-69,677 B` raw / `-26,932 B` gz)
  - `layers`: `202,450 B` raw / `80,854 B` gz
  - `sim-shared`: `140,064 B` raw / `51,346 B` gz (`-14,018 B` raw / `-4,318 B` gz)
  - `core-shared`: `74,073 B` raw / `30,152 B` gz
  - `sim-boot` entry: `43,893 B` raw / `15,297 B` gz (`-809 B` raw / `-282 B` gz)
  - `audio-light-shared`: `32,033 B` raw / `12,903 B` gz
  - `ring-v1` + `rolldown-runtime`: `846 B` raw / `617 B` gz
- **`worklet-dist.test.ts`:** `worklets=34 jsAssets=804 preloads=7 bootClosure=69` (`jsAssets <= 810`, `bootClosure <= 80`)
- **Bare `/` `initialHtmlAndPreloadGz`:** `87,007 B` gz (`<= 92,000 B` target, ratchet `102,000 B`)
- **`pnpm --filter @arcward/web run bench:lifecycle`:**
  - `sim-boot` (`8` chunks, `25(25u)` wasm down from `27(27u)`): `581.7 KiB` raw / `225.6 KiB` gzip9, `6.8669 ms` mean cold V8 ESM parse (`coldParseMs=7.659`, down from `8.4265 ms` mean / `8.927 ms`)
  - `index` (`7` chunks): `238.9 KiB` raw / `83.8 KiB` gzip9, `3.2527 ms` mean (`coldParseMs=3.5`)
