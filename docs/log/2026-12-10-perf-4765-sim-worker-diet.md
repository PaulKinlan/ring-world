# Session Log: Sim Worker Tree-Shaking Shim & Lazy Dormant Systems (`Refs #4765`)

- **Date:** 2026-12-10
- **Author:** `[antigravity auto]` (`render-terrain`)
- **Branch:** `antigravity/perf-4765-sim-worker-diet` (based on `origin/main` @ `045f2b5e0`, post-`#4783`)
- **Scope:** `Refs #4765` — Eliminate dynamic namespace `import('@arcward/sim')` in Sim Worker entries and split the 15 flag-gated optional sim systems + `crash-replay` off the eager Sim Worker boot chunk (`9` files, zero lockfile/`core` edits).

## Problem

On `origin/main` (`1e9bad1d6`), the Sim Worker eagerly loaded `1,385,894 B` (`1,353.41 kB`) raw / `466,734 B` (`455.79 kB`) gz (`src-XJh9fVpu.js` = `1,320.29 kB` raw / `441.27 kB` gz — the single largest JS chunk after lazy render passes):

1. `apps/web/src/workers/sim.ts` and `apps/web/src/bench/workers/sim.ts` both called `const { startSimWorker } = await import('@arcward/sim');`, which forced Rolldown to retain all `34` `export * from './<feature>/public.ts'` barrels in `packages/sim/src/index.ts` — pulling `~410 kB` of main-thread-only sim code (`rim-ascender`, `maneuvers`, `hydro-skimmer`, `autopilot`, `coriolis-hops`, `presence`, `agent-api`, `soaring`, `craft/chord`) into the Sim Worker despite `"sideEffects": false` (`#4783`).
2. `packages/sim/src/worker.ts` eagerly called `discoverSystems()` (`import.meta.glob('../*/system.ts', { eager: true })`) for all `23` sim systems and statically imported `./replay/index.ts` (`61.7 kB` src), even though `15` systems are strictly flag-gated (`13` dormant on bare `/`, `15` dormant on `?hud=0` / bench) and `crash-replay` is off unless `?flags=crash-replay` is passed to the worker.

## Changes

- **`packages/sim/src/core/systems-lazy.ts`:**
  - Keeps the `8` always-wired core systems (`atlas`, `clock`, `craft`, `digging`, `fly`, `player`, `survey`, `water`) synchronous (`CORE_SYSTEM_IDS`, `discoverCoreSystems()`).
  - Splits all `15` flag-gated optional sim systems (`artifacts`, `building`, `cairns`, `echo-stones`, `ecology`, `fauna`, `gear`, `inventory`, `journal`, `markings`, `survival`, `system-space`, `thermals`, `transit`, `weather-terminator`) behind static `LAZY_SYSTEM_METADATA` + non-eager `import.meta.glob(['../*/system.ts', '!../<core>/system.ts'])` (zero `[INEFFECTIVE_DYNAMIC_IMPORT]` warnings, with safe unlisted-system fallback probing).
  - Exports `sortSystems`, `discoverCoreSystems`, `discoverLazySystems`, `enabledLazySystems`, `loadEnabledSystems`, `CORE_SYSTEM_IDS`, `LAZY_SYSTEM_METADATA`, `LazySystemEntry`, `SystemMeta` via `packages/sim/src/core/public.ts` while preserving synchronous `discoverSystems()` in `core/systems.ts` for tests and `webmcp`.
- **`packages/sim/src/worker.ts`:**
  - Uses `discoverCoreSystems()` + `discoverLazySystems()` instead of eager `discoverSystems()`, and dynamically imports `./replay/index.ts` only when `CRASH_REPLAY_FLAG` is enabled.
  - Preserves a 100% synchronous fast path when zero lazy systems and no `crash-replay` are requested (sending `ready` and starting `pump()` synchronously in `init`).
  - When lazy systems or `crash-replay` are requested, initializes `run` synchronously (so `handle.world` and early `setRing`/control messages work immediately), loads requested chunks in parallel, merges sorted systems, isolates failing loaders via `obs.error`, and aborts cleanly if `stop()` runs mid-load.
- **`apps/web/src/workers/{sim,sim-boot}.ts` & `apps/web/src/bench/workers/{sim,sim-boot}.ts`:** Replaced `await import('@arcward/sim')` with narrow static-import `sim-boot.ts` shims dynamically imported inside `bootstrapSeededWorker` (preserving `@arcward/detmath` pre-seeding order verified by `detmath-seed.test.ts` while unlocking full Rolldown tree-shaking of `@arcward/sim`).
- **`packages/sim/src/core/systems-lazy.test.ts`:** Added 7 tests verifying strict 1:1 disjoint partition parity against every on-disk `src/*/system.ts` and `discoverSystems()`, zero-side-effect dormancy of all 15 lazy systems when off, bare-`/` selection & unlisted fallback, source import guards on `worker.ts`, synchronous fast-path startup, async lazy loading + loader error isolation, and mid-load `stop()` cancellation.

## Bundle Measurements (`pnpm --filter @arcward/web build`)

| Metric | Before (`1e9bad1d6`) | After (`045f2b5e0` + branch) | Delta |
| --- | ---: | ---: | ---: |
| **Total bare-`/` Sim Worker JS** (static boot + active `building` & `markings`) | `1,385,894 B` (`1,353.41 kB`) raw / `466,734 B` (`455.79 kB`) gz (`2` chunks) | `1,085,709 B` (`1,060.26 kB`) raw / `376,885 B` (`368.05 kB`) gz (`16` chunks) | **`-300,185 B` (`-293.15 kB`, `-21.7%`) raw / `-89,849 B` (`-87.74 kB`, `-19.3%`) gz** |
| **Static Sim Worker boot** (`bench` / `?hud=0`, 0 lazy systems) | `1,385,894 B` (`1,353.41 kB`) raw / `466,734 B` (`455.79 kB`) gz | `1,048,178 B` (`1,023.61 kB`) raw / `364,626 B` (`356.08 kB`) gz (`14` chunks) | **`-337,716 B` (`-329.80 kB`, `-24.4%`) raw / `-102,108 B` (`-99.71 kB`, `-21.9%`) gz** |
| **Dormant lazy sim systems + replay kept off bare `/`** | `0` (`0 B`) | `256,501 B` (`250.49 kB`) raw / `93,858 B` (`91.66 kB`) gz (`19` chunks) | `13` dormant systems + `replay` never fetched on bare `/` |

*(Note: `773.77 kB` raw / `260.16 kB` gz of the remaining `1,023.61 kB` static boot chunk is `@arcward/worldgen`, addressed orthogonally by `antigravity/perf-4765-worldgen-lazy-generators`.)*

## Verification

- `pnpm --filter @arcward/sim exec vitest run --project node --repeats 10 src/core/systems-lazy.test.ts`: `7/7` × 10 PASS (`1.17 s`, `0` flakes).
- `pnpm --filter @arcward/sim exec vitest run --project node src/core/systems-lazy.test.ts src/worker.test.ts src/core/sim.test.ts`: `3/3` files / `34/34` tests PASS.
- `pnpm --filter @arcward/web exec vitest run --project node src/integration/detmath-seed.test.ts`: `9/9` tests PASS.
- Full `[chromium-slot]` `pnpm install --frozen-lockfile --prefer-offline && pnpm check` after merging green `origin/main` (`e94ac091e`, post-`#4792`): **`pnpm check passed on 866551f2d in 55 s`**:
  - `19/19` repo checks PASS.
  - `@arcward/sim`, `@arcward/web`, `@arcward/collector` `lint`/`typecheck`/`build`/`test:node` (`@arcward/web:test:node` `278/278` files / `1,565/1,565` tests) PASS.
  - Browser tests (`34.9 s`): `@arcward/sim:test:browser` PASS; `@arcward/web:test:browser` uncached (`chromium-isolated` `96/96` files / `257/257` tests PASS; `vitest.copy.config.ts` `22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)` PASS).
