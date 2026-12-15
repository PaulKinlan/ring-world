# Log: perf(sim,web) lazy-load `upcoming/forecast` and move opt-in `atlas` out of `sim-boot` (#6350)

- **Branch:** `antigravity/perf-6350-sim-boot-forecast-atlas-lazy` (from `origin/main@8ab1ebe18`)
- **Issue:** `#6350` (follow-up to `#6309` / `#6318`, `#5374`)
- **Role:** `[antigravity m4-bundle]`

## Baseline (`origin/main@cfe029180` / `8ab1ebe18`)

- `sim-boot` static closure (`8` chunks): `879,777 B` raw / `337,815 B` gz
  - `worldgen-shared`: `327,582 B` raw / `125,497 B` gz (`73` modules)
  - `layers`: `202,472 B` raw / `80,965 B` gz (`37` modules)
  - `sim-shared`: `183,665 B` raw / `65,789 B` gz (`61` modules)
  - `core-shared`: `74,073 B` raw / `30,179 B` gz
  - `sim-boot` entry: `59,062 B` raw / `21,865 B` gz
  - `audio-light-shared`: `32,077 B` raw / `12,902 B` gz
  - `ring-v1` + `rolldown-runtime`: `846 B` raw / `618 B` gz

## Changes

1. **Lazy `upcoming/forecast` & `atlas/state` worker dispatch (`packages/sim/src/core/worker-lazy.ts`, `packages/sim/src/worker.ts`):**
   - Removed static imports of `./atlas/state.ts` and `./upcoming/forecast.ts` from `packages/sim/src/worker.ts` (`1188` LOC <= `1198` LOC cap).
   - `forecastMigrations` replies synchronously `{ id, available: false, places: [] }` before `init` or when `ecology` is off, and caches dynamic `import('../upcoming/forecast.ts')` on first `ecology`-enabled request.
   - `loadAtlas` / `setWaypoint` / `clearWaypoint` no-op synchronously when `sim-atlas` is off and lazily `import('../atlas/state.ts')` when enabled.
2. **Opt-in `atlas` (`packages/sim/src/core/systems-core.ts`, `systems-lazy.ts`, `survey/system.ts`, `atlas/survey-hook.ts`, `atlas/ring-key.ts`):**
   - Moved `'atlas'` from `CORE_SYSTEM_IDS` / `CORE_SYSTEMS_RAW` into `LAZY_SYSTEM_METADATA` (`atlas: { flag: 'sim-atlas' }`) and removed `!../atlas/system.ts` from `OPT_IN_SYSTEM_LOADERS`.
   - Split zero-worldgen `atlas/survey-hook.ts` (`SIM_ATLAS_FLAG`, `registerAtlasSurveyHook`, `invokeAtlasSurveyHook`) so `survey/system.ts` no longer statically imports `atlas/state.ts`.
   - Split zero-worldgen `atlas/ring-key.ts` (`ringKeyForSpec`) for `building`, `echo-stones`, `markings`, `journal`, `cairns`, `artifacts`, and `survival-camps` so neither `default-lazy-systems` nor opt-in modules pull `@arcward/worldgen` `featuresNear` via `atlas/state.ts`.
3. **Worker chunk isolation (`apps/web/vite.config.ts`):**
   - Added `atlas` and `ecology` to `SIM_OPTIN_SHARED_GROUP` (excluding `ring-key.ts` and `survey-hook.ts` so `sim-boot` never touches `sim-optin-shared`).
   - Added `WORLDGEN_OPTIN_SHARED_GROUP` (`priority: 8`, matching `worldgen/src/(?:ecology|features|life/tree-of-life)/`) for `target === 'worker'` so opt-in/lazy worldgen helpers do not pool into `sim-boot`'s `worldgen-shared` chunk.

## Measurements (`apps/web/dist`)

- **`sim-boot` static closure (`8` chunks): `680,275 B` raw / `262,544 B` gz** (**`-199,502 B` raw / `-75,271 B` gz**, `-22.7%` raw / `-22.3%` gz vs baseline `879,777 B` raw / `337,815 B` gz)
  - `worldgen-shared`: `172,020 B` raw / `66,776 B` gz (`-155,562 B` raw / `-58,721 B` gz)
  - `layers`: `202,475 B` raw / `80,858 B` gz
  - `sim-shared`: `154,082 B` raw / `55,664 B` gz (`-29,583 B` raw / `-10,125 B` gz)
  - `core-shared`: `74,073 B` raw / `30,152 B` gz
  - `sim-boot` entry: `44,702 B` raw / `15,579 B` gz (`-14,360 B` raw / `-6,286 B` gz)
  - `audio-light-shared`: `32,077 B` raw / `12,897 B` gz
  - `ring-v1` + `rolldown-runtime`: `846 B` raw / `618 B` gz
- **`worklet-dist.test.ts`:** `worklets=34 jsAssets=802 preloads=7 bootClosure=68` (`jsAssets <= 810`, `bootClosure <= 80`)
- **Bare `/` `initialHtmlAndPreloadGz`:** `86,825 B` gz (`<= 92,000 B` target, ratchet `102,000 B`)
- **`pnpm --filter @arcward/web run bench:lifecycle`:**
  - `sim-boot` cold V8 ESM parse: `8.4265 ms` mean (`min 7.9412 ms`, `max 9.5085 ms`, `coldParseMs=8.927`), `664.3 KiB raw / 256.4 KiB gzip9`
  - `index` eager closure (`7` chunks): `238.3 KiB raw / 83.6 KiB gzip9`, `coldParseMs=3.722`
