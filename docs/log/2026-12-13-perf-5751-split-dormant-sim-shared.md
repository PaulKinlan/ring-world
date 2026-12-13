# Work Log: Isolate Bare `/` Cold-Boot Chunks From Dormant Sim & Worldgen Kernels (`#5751`)

- **Author:** `[antigravity gemini-4-neon-high]`
- **Date:** 2026-12-13
- **Issue:** `#5751` (`web: boot-features and lazy-shared pull dormant sim kernels into active default features`)
- **Branch:** `antigravity/perf-5751-split-dormant-sim-shared`

## Root Causes Identified

1. **Flag Hub eagerly imported `skeleton/flags.ts` on bare `/`:**
   - `apps/web/src/flag-hub/boot.ts` and `apps/web/src/flag-hub/presets.ts` statically imported `allFlags()` from `../skeleton/flags.ts` (`import.meta.glob('../flags/*.ts', { eager: true })`), dragging all 177 flag modules — including `ringworld-flight` (`29.6 kB` gz) -> `lazy-shared` (`47.1 kB` gz) -> `sim-shared` (`128.5 kB` gz, including `craft/chord/wasm` & `thermals/wasm`) — onto bare `/`.
2. **Catch-all `minShareCount: 2` Rolldown chunk groups in `apps/web/vite.config.ts`:**
   - `SIM_SHARED_GROUP`, `WORLDGEN_SHARED_GROUP`, `MAIN_LAZY_SHARED_GROUP`, `MAIN_UI_SHARED_GROUP`, and `MAIN_AUDIO_SHARED_GROUP` pooled active bare-`/` shared modules into the same chunks as dormant opt-in subsystems (`craft/chord/wasm`, `thermals/wasm`, `artifacts/wasm`, `building/wasm`, `terraced-garden-wasm`, `volcanic-caldera-wasm`, `ringworld-flight/compose.ts`).
   - `DEFAULT_MAIN_BOOT_RE` also listed `integration/start-view-search.ts` (a Worker-less dynamic fallback), causing an `[INEFFECTIVE_DYNAMIC_IMPORT]` warning and pulling placement/generator helpers into `boot-features`.
3. **Transitive source-level edges inside `@arcward/sim` and `apps/web/src/transit`:**
   - Active bare-`/` modules (`fauna/state.ts`, `ecology/state.ts`, `water/state.ts`, `survey/artificial-state.ts`, `lap/table.ts`, `craft/tuning.ts`, `echo-stones/boot.ts`, `world-screens/transit-board/model.ts`) imported tiny pure helpers/constants (`isFiniteRingPos`, `WALK_SPEED_MPS`, `EYE_HEIGHT_M`, `isFullRingSpec`, `defaultGroundForRing`, `getTerminatorWeatherState`, `TICK_HZ`, `computePhysicalCarriageSpeedMps`, `formatStationName`) from files that statically imported dormant WASM kernels (`player/wasm`, `water/wasm`, `weather-terminator/wasm`, `transit/wasm`).

## Changes Made

- **Virtual zero-import Flag Hub catalog (`apps/web/dev/flag-manifest.ts`, `apps/web/src/skeleton/virtual-flag-manifest.d.ts`, `apps/web/src/flag-hub/{boot,presets}.ts`):**
  - Added `virtual:arcward-flag-hub-catalog` emitting static JSON metadata (`name`, `task`, `turnsOn`, `defaultEnabled`, `hub`) extracted from `apps/web/src/flags/*.ts` at Vite/Vitest load time with zero runtime module imports (`+0 B` on `index.html` preload).
  - Updated `flag-hub/boot.ts` and `flag-hub/presets.ts` to read `FLAG_HUB_CATALOG` instead of importing `skeleton/flags.ts`.
- **Lightweight dependency-free helper splits (`packages/sim`, `apps/web/src/transit`):**
  - Split `packages/sim/src/core/tick-hz.ts`, `packages/sim/src/player/geom.ts`, `packages/sim/src/player/ring-ground.ts`, `packages/sim/src/weather-terminator/store.ts`, `packages/sim/src/transit/physics.ts`, and `apps/web/src/transit/station-name.ts` (100% backwards-compatible re-exports preserved).
- **Reachability-isolated main-thread Rolldown chunk groups (`apps/web/vite.config.ts`):**
  - Added higher-priority `boot-shared`, `boot-ui`, `boot-audio`, `boot-sim`, and `boot-worldgen` groups for `target === 'main'` so active bare-`/` defaults stay cleanly isolated from dormant `sim-shared`, `worldgen-shared`, `lazy-shared`, `ui-shared`, and `audio-shared` chunks.
  - Removed `integration/start-view-search.ts` from `DEFAULT_MAIN_BOOT_RE`.
- **Regression tests:**
  - Added `apps/web/src/flag-hub/flag-hub-catalog.test.ts` verifying 1:1 parity between `FLAG_HUB_CATALOG` and `allFlags()` and asserting zero static `skeleton/flags.ts` imports in `flag-hub/{boot,presets}.ts`.
  - Extended `apps/web/vite.config.test.ts` verifying group isolation rules and asserting zero dormant shared chunks or dormant WASM sources in built `apps/web/dist` bare `/` closure.

## Measurements (`@arcward/web` production build + `pnpm --filter @arcward/web run bench:lifecycle`)

| Metric | Baseline (`31ae6c043`) | After (`#5751`) | Delta |
| --- | ---: | ---: | ---: |
| Bare `/` `HTML + default-boot-barrel` chunks | 30 | **23** | **-7 chunks (-23.3%)** |
| Bare `/` `HTML + default-boot-barrel` raw JS | 3,163.0 kB | **2,163.2 kB** | **-999.8 kB (-31.6%)** |
| Bare `/` `HTML + default-boot-barrel` gzip JS | 1,046.9 kB | **736.1 kB** | **-310.8 kB (-29.7%)** |
| Bare `/` `@arcward/sim` gzip (`sim-shared` -> `boot-sim`) | 166.9 kB | **39.7 kB** | **-127.2 kB (-76.2%)** |
| Bare `/` `@arcward/worldgen` gzip (`worldgen-shared` -> `boot-worldgen`) | 245.0 kB | **166.9 kB** | **-78.1 kB (-31.9%)** |
| Bare `/` `@arcward/ui` gzip (`ui-shared` -> `boot-ui`) | 53.6 kB | **25.9 kB** | **-27.7 kB (-51.7%)** |
| Dormant WASM / chunk leaks on bare `/` | 13 | **0** | **-100%** |
| `bench:lifecycle` `graph[audio]` gzip9 / WASM blobs / coldParseMs | 1,047.1 KiB / 76 / 36.688 ms | **737.0 KiB / 42 / 21.775 ms** | **-310.1 KiB / -34 WASM / -40.6% parse** |
| `bench:lifecycle` `workerColdParseMsSum` | 66.019 ms | **46.382 ms** | **-19.637 ms (-29.7%)** |
| `bench:lifecycle` `graph[index]` gzip9 / coldParseMs | 99.8 KiB / 4.315 ms | **99.7 KiB / 3.586 ms** | **-0.1 KiB / -16.9% parse** |
| `bundle-budget` (`index.html` + preloads <= 115 kB gz, `onboarding-boot` <= 90 kB gz) | 99.8 kB / 45.6 kB | **99.7 kB / 45.5 kB** | **PASS (improved)** |
