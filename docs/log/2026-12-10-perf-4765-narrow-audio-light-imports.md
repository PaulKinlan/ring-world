# 2026-12-10 — Narrow `@arcward/audio` and `@arcward/light` Dynamic Imports (`Refs #4765`)

- **Tool / Model:** Antigravity (`@render-trees`, `Refs #4765` audit item `#4` from `#11951` / `#11965`)
- **Branch:** `antigravity/perf-4765-narrow-audio-light-imports`
- **Base `origin/main`:** `420abfdb1` -> merged `a8024e50a`

## What Was Done

Replaced the 5 dynamic namespace `import('@arcward/audio')` and 3 dynamic namespace `import('@arcward/light')` calls in the main-thread lazy audio/scrim runtimes with tiny static re-export shims so Rolldown can tree-shake unused package exports cleanly (`sideEffects` metadata landed in `#4783`, `?worker&url` worklet bundling landed in `#4782`):

1. **`@arcward/audio` narrow shims (eliminated dynamic namespace objects):**
   - `apps/web/src/audio/ambience-audio-shim.ts` <- `apps/web/src/audio/ambience-boot.ts` (`airDensityScale`, `DEFAULT_AIR_THICKNESS_M`, `startAmbienceAudio`, `windStrength`)
   - `apps/web/src/audio/soundscape-audio-shim.ts` <- `apps/web/src/audio/soundscape-boot.ts` (13 soundscape/footstep/rim/craft audio functions & constants)
   - `apps/web/src/audio/stings-audio-shim.ts` <- `apps/web/src/audio/stings-boot.ts` (`createStingPlayer`, `formatStingCaption`)
   - `apps/web/src/hydro-skimmer/audio-shim.ts` <- `apps/web/src/hydro-skimmer/boot.ts` (`HydroSkimmerSynth`)
   - `apps/web/src/underground-caves/audio-shim.ts` <- `apps/web/src/underground-caves/boot.ts` (`DEFAULT_AIR_THICKNESS_M`, `startSoundscapeAudio`)

2. **`@arcward/light` narrow shim (`{ createLightSample, lightAtInto }`):**
   - `apps/web/src/shared/light-sample-shim.ts` <- `apps/web/src/flags/ui-adaptive-scrim.ts`, `apps/web/src/audio/soundscape-boot.ts`, `apps/web/src/audio/stings-boot.ts`
   - Placed in `src/shared/` (never `src/flags/`, which `skeleton/flags.ts` and `skeleton/bundle-diet.test.ts` scan eagerly via `import.meta.glob`).
   - Kept `apps/web/src/audio-director/boot.ts` (`L4381`) and `apps/web/src/audio/gesture-unlock.ts` untouched (`#4781`).

3. **Tests & Guards:**
   - `apps/web/dev/worklet-dist.test.ts`: detects genuine emitted AudioWorklet bundles in `dist/assets/` via `/\bregisterProcessor\s*\(/` instead of `/^(?:worklet|wind)-.+\.js$/` (which misclassified shared main-thread `wind-params-*.js` as a worklet and hardcoded `37` even though 3 `@arcward/audio` worklets — `salar-saltflats`, `unified-worklet`, `worklet/wind.ts` — are unreferenced in `apps/web/src/` and now tree-shake out cleanly). Enforces `34..37` self-contained `registerProcessor` worklet bundles with `0` `.ts` leaks, `0` `video/mp2t` URIs, and `0` external `import` statements.
   - `apps/web/src/skeleton/bundle-diet.test.ts`: added source guard ensuring no `apps/web/src/**/*.ts` file outside `audio-director/boot.ts` re-introduces bare dynamic namespace `import('@arcward/audio')` or `import('@arcward/light')`.
   - `apps/web/src/flags/audio-soundscape.test.ts` & `apps/web/src/flags/audio-stings.test.ts`: pre-warm the new local shim modules alongside `@arcward/audio` and `@arcward/light` before `vi.useFakeTimers()` runs.

## Production Bundle Measurements (`pnpm --filter @arcward/web build`)

Measured on `420abfdb1` before vs. after (gzip = Node `zlib.gzipSync(..., { level: 9 })`):

| Metric / Entrypoint | Before (`420abfdb1`) | After (narrow shims) | Delta |
| --- | --- | --- | --- |
| Total `dist/assets/*.js` | `20,380,277 B` raw (`401` files) | `19,830,326 B` raw (`412` files) | **`-549,951 B` (`-550.0 kB`) raw** |
| Total `dist/assets/*.js` gz | `6,660,946 B` gz | `6,450,482 B` gz | **`-210,464 B` (`-210.5 kB`) gz** |
| Shared `@arcward/audio` monolith (`src-Bu133d91.js`) | `795,233 B` raw / `281,360 B` gz (`227` files) | **`0 B` (eliminated)** | **`-795,233 B` raw / `-281,360 B` gz** |
| Emitted AudioWorklets (`registerProcessor`) | `37` (`698,336 B` raw / `290,901 B` gz) | `34` (`646,681 B` raw / `269,649 B` gz) | **`-3` unused worklets (`-51,655 B` raw / `-21,252 B` gz)** |
| `ambience-boot.ts` audio closure | `795,233 B` raw / `281,360 B` gz | `8,736 B` raw / `4,035 B` gz | **`-98.6%` gz** |
| `soundscape-boot.ts` audio closure (bare `/` default-on) | `795,233 B` raw / `281,360 B` gz | `25,790 B` raw / `10,392 B` gz | **`-96.3%` gz** |
| `stings-boot.ts` audio closure | `795,233 B` raw / `281,360 B` gz | `18,584 B` raw / `8,079 B` gz | **`-97.1%` gz** |
| `hydro-skimmer/boot.ts` audio closure | `795,233 B` raw / `281,360 B` gz | `17,196 B` raw / `7,289 B` gz | **`-97.4%` gz** |
| `underground-caves/boot.ts` audio closure | `795,233 B` raw / `281,360 B` gz | `14,533 B` raw / `5,848 B` gz | **`-97.9%` gz** |
| HTML `<modulepreload>` set | `42` files (`411,049 B` raw / `143,277 B` gz) | `43` files (`411,649 B` raw / `143,729 B` gz) | `+600 B` raw / `+452 B` gz (`seqlock` `394 B` split) |
| Shared `@arcward/light` (`src-CIILVZ80.js`) | `38,415 B` raw / `15,115 B` gz (`15` files) | `38,415 B` raw / `15,115 B` gz | `0 B` (shared by `src/world.ts` & sibling callers) |

## Verification

- Targeted repeats (`vitest run --project node --repeats 5` on `bundle-diet`, `audio-ambience`, `audio-soundscape`, `audio-stings`, `underground-caves`, `runtime-boot`, `hydro-skimmer`): **`7/7` files / `43/43` tests × 5 passed in `2.36 s`**.
- `pnpm --filter @arcward/web exec vitest run --project node dev/worklet-dist.test.ts`: **1/1 passed** (`5.10 s`).
- Full off-GPU `pnpm check --browser=none` (`420abfdb1` working tree): **`19/19` repo checks (`2.9 s`) + `@arcward/web` (`typecheck`, `lint` `995` files, `build`, `test:node` `278/278` files / `1,566/1,566` tests in `17.39 s`) passed in `22 s` (`0` cached)**.
- Full off-GPU `pnpm check --browser=none` (`ba03c7d5e`, merged with `origin/main` `1f9128d16`): **`pnpm check passed on ba03c7d5e in 51 s`** (`0` cached: `19/19` repo checks + `@arcward/web` `278/278` / `1,568/1,568` + `build`).
- Full uncached `[chromium-slot]` `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on **`9177be44e`** (merged cleanly with `origin/main` `e4c4b292c`): **`pnpm check passed on 9177be44e in 113 s`** (`0` cached across all `5` Turbo tasks: `19/19` repo checks in `5.7 s`, `@arcward/web` `lint` `1,001` files, `typecheck`, `build` `2,386` modules, `test:node` **`278/278` files / `1,568/1,568` tests**, and `test:browser` **`chromium-isolated` `97/97` / `258/258` + `vitest.copy.config.ts` `22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)`** in `71.9 s`).
