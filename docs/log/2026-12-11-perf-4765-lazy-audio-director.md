# Lazy Per-Biome Audio Director Engines + Narrow `@arcward/light` & `@arcward/worldgen` Shims (`Refs #4765`)

- **Date:** 2026-12-11
- **Agent / Tool:** `[antigravity auto]` (`render-terrain`)
- **Branch:** `antigravity/perf-4765-lazy-audio-director`
- **Issue:** `Refs #4765`

## Summary

Split all 21 `audio-director` WebAudio worklet engines out of `apps/web/src/audio-director/boot.ts` into narrow per-engine lazy-load shims with on-demand biome/mode/event activation, eliminated the static `packages/audio/src/*/types.ts` `compute*Targets` pull from `boot.ts`'s static closure, and replaced the last bare `import('@arcward/light')` and `import('@arcward/worldgen')` dynamic namespace imports in `boot.ts` with narrow re-export shims.

## Changes

- **`apps/web/src/audio-director/engines/*.ts` (21 narrow 1-line shims) + `apps/web/src/audio-director/engines/loaders.ts`:**
  - Each of the 21 `@arcward/audio` engines (`habitat`, `traversal`, `storm`, `biome`, `beacons`, `water`, `cylinder`, `volcanic`, `glacier`, `desert`, `shelter`, `builders-gate`, `maglev`, `soaring-wind`, `excavation`, `cave-drip`, `aurora-choir`, `tidal-estuary`, `redwood-canopy`, `obsidian-steppe`, `coral-lagoon`) is dynamically imported through its own narrow shim so Vite/Rolldown splits every engine's `start.ts`, `types.ts` (`compute*Targets`), and AudioWorklet asset out of `boot.ts` while keeping all 34 AudioWorklets emitted and self-contained (`dev/worklet-dist.test.ts`).
- **`apps/web/src/audio-director/worldgen-height-shim.ts`:**
  - Narrow `{ heightAt, ringContext }` re-export shim replacing bare `import('@arcward/worldgen')` in `boot.ts`.
- **`apps/web/src/audio-director/boot.ts`:**
  - Removed all 21 static `start*` value imports from `@arcward/audio`.
  - Added single-flight `launchEngine()` with deduplication (`loadingEngines`), CSP/load failure isolation (`failedEngines`), and mid-load disposal safety (`disposed` / `director.context !== ctx` check so late-resolving dynamic imports never mount or leak AudioWorkletNodes after `stop()`).
  - Preserved 100% synchronous startup when custom test factories (`opts.start*`) are injected, while gating the 18 situational/biome/feature engines on their exact pure activation predicates on the default WebAudio path and waking them immediately on `sync*Params()`, `onRingChange`, `onView` (airborne takeoff), `onWeatherFlash`, `onDiggingState` (`option-b-window`), and `triggerBloom('eclipse')`.
  - Replaced bare `import('@arcward/light')` with `import('../shared/light-sample-shim.ts')` and bare `import('@arcward/worldgen')` with `import('./worldgen-height-shim.ts')`.
  - Switched `getStatus()` to zero-import `formatAudioDirector*Status` formatters (using live `last*Targets` whenever an engine is running, and silent dormant defaults while not yet started) so `boot.ts` no longer pulls 18 `packages/audio/src/*/types.ts` shared chunks onto bare `/`.
- **`apps/web/src/audio-director/types.ts`:**
  - Inlined pure scalar threshold mirrors (`AUDIO_DIRECTOR_THRESHOLD_MIRRORS`) and 5 1-line union guards for `build*Sample`, and added `formatAudioDirector*Status` helpers while keeping every existing `resolveAudioDirector*Status` export intact.
- **`apps/web/src/skeleton/bundle-diet.test.ts`:**
  - Removed the `'!../audio-director/boot.ts'` exemption from the bare `import('@arcward/{audio,light}')` diet guard — zero non-test files in `apps/web/src/` now call bare dynamic `@arcward/audio` or `@arcward/light`.
- **`apps/web/src/audio-director/lazy-engines.test.ts`:**
  - Verifies static import/shim guards, exact parity of all 20 scalar threshold mirrors against canonical `@arcward/audio` exports, bare-`/` dormancy (only 5 active engines load on default `tessaly-dawn` midday walk; all 16 dormant engines remain unloaded until woken by their matching event or ring swap), flash/glass-guard wakeups, single-flight deduplication, mid-load `stop()` leak prevention, and load/`ready` failure isolation.

## Bundle & Worklet Measurements (`pnpm --filter @arcward/web build`, vs `origin/main` `7d5d5f064`)

Measured directly from `apps/web/dist/assets/` (raw bytes and `zlib.gzipSync`, `0` `[INEFFECTIVE_DYNAMIC_IMPORT]` warnings):

| Metric (`?flags=audio-director` on bare `/` `tessaly-dawn` inland midday walk) | Before (`7d5d5f064`) | After | Delta |
| --- | ---: | ---: | ---: |
| `audio-director/boot.ts` chunk (`boot-*.js`) | `232.50 kB` raw / `55.94 kB` gz | `117.83 kB` raw / `34.09 kB` gz | **`-114.67 kB` raw (`-49.3%`) / `-21.85 kB` gz (`-39.1%`)** |
| `audio-director/boot.ts` static closure | `256.39 kB` raw / `65.94 kB` gz (`10` chunks) | `144.01 kB` raw / `45.16 kB` gz (`11` chunks) | **`-112.38 kB` raw (`-43.8%`) / `-20.78 kB` gz (`-31.5%`)** |
| AudioWorklets referenced in static closure | `22 / 34` (`384.64 kB` raw / `160.70 kB` gz) | `1 / 34` (`15.11 kB` raw / `6.85 kB` gz) | **`-21` worklets (`-369.53 kB` raw / `-153.85 kB` gz)** |
| Dynamic `@arcward/light` target (`light-sample-shim`) | `35.59 kB` raw / `13.76 kB` gz (`src-Brzk7MEb.js`) | `16.83 kB` raw / `7.49 kB` gz (`light-bIdFchWg.js`) | **`-18.76 kB` raw (`-52.7%`) / `-6.27 kB` gz (`-45.6%`)** (`src-Brzk7MEb.js` eliminated) |
| Dynamic `@arcward/worldgen` target (`worldgen-height-shim`) | `613.81 kB` raw / `224.38 kB` gz (`src-D87y6Px3.js`) | `184.29 kB` raw / `71.12 kB` gz (`overview-DgnOq0Fc.js`) | **`-429.52 kB` raw (`-70.0%`) / `-153.26 kB` gz (`-68.3%`)** |
| Active engines + worklets on bare `/` unlock | `21` engines (inlined) + `22` worklets (`384.64 kB` / `160.70 kB` gz) | `5` engines (`26.73 kB` / `10.59 kB` gz) + `6` worklets (`107.41 kB` / `46.59 kB` gz) | **`-16` dormant engines (`94.07 kB` / `37.79 kB` gz) + `-16` worklets (`277.22 kB` / `114.11 kB` gz) skipped** |
| **Combined bare-`/` audio-director transfer** | **`1,290.43 kB` raw / `464.78 kB` gz** | **`479.39 kB` raw / `181.11 kB` gz** | **`-811.04 kB` raw (`-62.9%`) / `-283.67 kB` gz (`-61.0%`)** |

## Verification

- `pnpm --filter @arcward/web exec vitest run --project node src/audio-director/lazy-engines.test.ts --repeats 5`: `5/5` tests × 5 repeats PASS (`42 ms`).
- `pnpm --filter @arcward/web exec vitest run --project node src/audio-director/audio-director.test.ts src/skeleton/bundle-diet.test.ts src/flags/audio-flags-safety.test.ts dev/worklet-dist.test.ts`: `4/4` files, `33/33` tests PASS (`2.25 s`, `34` self-contained AudioWorklets verified).
- Off-GPU check (`pnpm install --frozen-lockfile --prefer-offline && pnpm check --browser=none`, `0 cached`): **`pnpm check passed on 53fd0a085 in 19 s`** (`19/19` repo checks in `2.7 s`; `@arcward/web` `lint` `1,130` files, `typecheck`, `build`, `test:node` **`304/304` files / `1,757/1,757` tests** in `13.96 s`).
- Full uncached workspace + Chromium check (merged onto green `8c824ff1a`, `0` cached):
  - `pnpm install --frozen-lockfile --prefer-offline && pnpm check`
  - **`pnpm check passed on ff2941257 in 168 s`** (`19/19` repo checks `7.0 s`; `@arcward/web:test:node` **`308/308` files / `1,785/1,785` tests** in `8.52 s`; `@arcward/web:test:browser` `chromium-isolated` **`104/104` / `296/296`** `97.68 s` + `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)`** `35.93 s`).
