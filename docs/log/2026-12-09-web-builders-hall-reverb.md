# Log: Wire Builders' Hall Metallic Reverb (`hallResonance`) into `?flags=audio-soundscape` (#1750)

- **Date:** 2026-12-09
- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Issue:** `#1750` (follow-up from `#4161` building on merged `#1569` Builders' Hall metallic reverb in `@arcward/audio`)
- **Branch:** `antigravity/feat-web-builders-hall-reverb`

## What Was Changed

1. **`apps/web/src/audio/builders-hall.ts`** — Added spatial Builders' Hall resonance evaluator (`computeBuildersHallResonance`, `createBuildersHallCache`, `createWorldgenBuildersHallQueries`):
   - Evaluates smooth proximity falloff (`smoothFalloff`) toward nearby Builders' architectural landmarks using cached `@arcward/worldgen` queries (`0` bare `/` bundle overhead — uses `import type` only, with worldgen functions passed lazily via `worldgenMod` inside `?flags=audio-soundscape`):
     - **Model-site ruins & builder stations (`modelSitesFor` on cached 3×3 level-2 `256 m` tile neighborhood):** `'station'` (`0.95` peak) and `'ruin'` (`0.82` peak) scaled smoothly by `site.scale`; `'prop'` sites excluded cleanly.
     - **Subterranean transit vaults & rim-wall concourses (`stationsNear`, cached per `48 m` displacement):** `'buried-undercroft'` (`vaultPos` `1.0` peak + surface collar `0.55` peak) and `'rim-terminal'` / `'surface-hub'` (`0.78` / `0.68` peak).
     - **Subterranean undercroft & starwell caves (`caveSampleInto` below terrain & `caveEntrancesNear`):** `'undercroft'` and `'starwell'` carved chambers/shafts (`0.76..0.96`).
   - Strictly gates output to `0` in vacuum (`airDensity <= 0.005` or altitude `>= airThicknessM`) and invalidates spatial caches automatically on `RingSpec` change (`resetCacheIfRingChanged`).

2. **`apps/web/src/flags/audio-soundscape.ts`** — Wired `hallResonance` into `computeSoundscapeSnapshotParams` (including strict vacuum/above-atmosphere `0` clamping) and 10 Hz `syncFromPose` (`hallCache` / `cachedHallQueries`, cleaned up on `onRingChange` and `dispose`), automatically driving both `#1569` AudioWorklet metallic reverb (`SharedArrayBuffer` / `setParams`) and `"Builders' hall resonance"` directional captions (`builders-hall` cue kind).

3. **`apps/web/src/audio/builders-hall.test.ts` & `apps/web/src/flags/audio-soundscape.test.ts`** — Tested ruins/props/undercroft-vaults/starwells/undercroft-caves resonance curves, vacuum zeroing, tile cache stability, ring-swap invalidation, `measureBudget` overhead (`0.0006 ms/call` cached), and live `flag.apply()` end-to-end parameter + caption propagation.

## Verification & Measurements

- `pnpm biome check .` (via `pnpm turbo typecheck lint --affected`): **PASS** (`324/324` files in `@arcward/web`, `0` fixes)
- `pnpm --filter @arcward/web typecheck`: **PASS** (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`)
- `pnpm --filter @arcward/web exec vitest run --project node src/audio/builders-hall.test.ts src/flags/audio-soundscape.test.ts`: **PASS (`2/2` files, `10/10` tests)**:
  - `src/audio/builders-hall.test.ts`: `2/2` (`148 ms`; `computeBuildersHallResonance cached = 0.0006 ms/call`, `factor = 1.00`, budget `0.10 ms`, Rule-9 CI ceiling `1.0 ms`)
  - `src/flags/audio-soundscape.test.ts`: `8/8` (`581 ms`, including `soundscapeViews`/`readSoundscapeParams` `hallResonance > 0.5` + `'builders-hall'` caption event)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/audio-soundscape.browser.test.ts`: **PASS (`1/1` file, `2/2` tests in `653 ms` / `2.84 s` total)**
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm turbo typecheck lint --affected`: **PASS (`2/2`, `2.078 s`)**
- `pnpm --filter @arcward/web build`: **PASS (`721 modules`, `1.21 s`)**
