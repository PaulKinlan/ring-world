# 2026-12-09 — Ringworld Shadow-Square Terminator Microclimate PR 1/2 (`#1106`, `@arcward/sim`)

- **Agent:** `[antigravity gemini-4-neon-xhigh]` (swarm worker `light`)
- **Task / Issue:** `docs/tasks/terminator-microclimate.md`, `Refs #1106` (PR 1/2: deterministic sim solver & auto-discovered sim system)
- **Branch:** `antigravity/feat-1106-terminator-weather-p1`

## What changed

1. **Task spec (`docs/tasks/terminator-microclimate.md`):**
   - Documented the 2-PR split for Ringworld Shadow-Square Terminator Microclimates (`M2`, `wave: 14`, strictly behind `?flags=terminator-weather` OFF by default, zero `@arcward/core` or lockfile changes).
2. **Deterministic microclimate solver (`packages/sim/src/weather-terminator/{types,field}.ts`):**
   - Defined `TERMINATOR_WEATHER_FLAG = 'terminator-weather'`, `TerminatorWeatherPhase`, `TerminatorMicroclimateSample`, `TerminatorWeatherTuning`, `DEFAULT_TERMINATOR_WEATHER_TUNING`, `TerminatorMicroclimateOptions`, and `TerminatorClimateProvider`.
   - Implemented allocation-free `createTerminatorMicroclimateSample()` and `evaluateTerminatorMicroclimateInto(spec, absS, u, heightM, aglM, timeS, opts?, out?)` using pure arithmetic and `@arcward/light` (zero `Math.random`, zero `Date.now`, zero `ringClass` branching, zero per-call heap allocations):
     - Supports `squares`, `orbital`, and `artificial` (`axis-line` & `track-sun`) light schemes, with brownout-flicker rejection on degraded artificial rings and per-segment `repairedMask` handling.
     - Warming dawn edge produces ground-hugging mist (`mistDensity`, `mistHeightM`) and specular ground `dewGlint` weighted by local climate moisture and temperature condensation potential; cooling dusk edge drives stronger `gustMps` and `audioGustLevel`, plus rim-wall inward katabatic downslope breeze (`gustU` directed toward `u = 0`).
     - Zeroes cleanly in vacuum (`atmosphere.density <= 0`), above the atmospheric microclimate ceiling, at noon/midnight, and on non-finite inputs; wraps time modulo lighting period so huge timestamps (`1e15 s`) remain accurate.
3. **Per-world WeakMap runtime & auto-discovered system (`packages/sim/src/weather-terminator/{state,system}.ts`):**
   - Auto-discovered `system` at `order: 224` (after `echo-stones` `222`).
   - Strictly dormant (`O(1)` `Set.has()` no-op, `getTerminatorWeatherState` returns `null`) unless `?flags=terminator-weather` is present.
   - Caches `@arcward/worldgen` `climateInto` and ground surface height per `250 m` travel cell (`climateRefreshDistM`) with injectable `setTerminatorWeatherClimateProvider` for lightweight tests; emits low-frequency `obs.event('weather_terminator.phase', { phase })` on phase transitions only (zero coordinates).
4. **Additive barrel exports (`packages/sim/src/index.ts`):**
   - Re-exported `weather-terminator/{field,state,types}.ts` alphabetically with zero changes to any other sim module.
5. **TDD unit & budget suite (`packages/sim/src/weather-terminator/weather-terminator.test.ts`):**
   - Covers `squares`, `orbital`, and `artificial` (`axis-line` degraded brownout rejection + dead-ring per-segment `repairedMask`), dawn mist/dew vs dusk gusts, moisture sensitivity, rim-wall inward flow, vacuum/ceiling/AGL/non-finite/`1e15 s` guards, system auto-discovery at `order: 224`, flag dormancy, real `@arcward/worldgen` climate fallback, and `@arcward/perfkit` `measureBudget` CPU budgets.

## Verification & measurements

All checks run on final code after fast-forwarding onto `origin/main@34893ed2`:

- `pnpm -s biome check packages/sim/`: `112/112` files (`0` errors, `0` warnings).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm -s turbo run typecheck lint --affected`: `4/4` PASS (`1.03 s`).
- `pnpm --filter @arcward/sim exec vitest run --project node src/weather-terminator/weather-terminator.test.ts`: `4/4` PASS (`1.12 s`) with `@arcward/perfkit` `measureBudget`:
  - `evaluateTerminatorMicroclimateInto`: **`3.11 us/call`** normalised (`factor 1.00`, real budget `20 us` — `6.4x` headroom)
  - `idle stepTerminatorWeather` (flag off): **`0.025 us/tick`** normalised (`factor 1.00`, real budget `5 us` — `200x` headroom)
  - `active stepTerminatorWeather` (flag on): **`2.73 us/tick`** normalised (`factor 1.00`, real budget `20 us` — `7.3x` headroom)
- `pnpm --filter @arcward/sim exec vitest run --project node`: `27/28` files passed (`1` pre-existing skipped `water/capture.test.ts`), `238/239` tests passed (`3.74 s`).
- `pnpm --filter @arcward/web build`: `477` modules built in `422 ms`.

## What remains

- **PR 2/2 (`Closes #1106`):** Wire `getTerminatorWeatherState` / `evaluateTerminatorMicroclimateInto` to optional ambient mist/dew modulation (`packages/render/src/ambient/**`) and soundscape wind-gust boost strictly behind lazy-loaded `apps/web/src/flags/terminator-weather.ts`, with Node + headless Chromium tests and live Cloudflare Preview verification.
