---
id: terminator-microclimate
title: "Ringworld Shadow-Square Terminator Microclimate: dawn mist, dew glint, and dusk gusts (#1106)"
milestone: M2
wave: 14
package: packages/sim
owns:
  - packages/sim/src/weather-terminator/**
  - packages/sim/src/index.ts                 # additive re-exports only
  - packages/render/src/weather-terminator/** # PR 2/2: fullscreen depth-aware mist/dew/gust pass
  - apps/web/src/weather-terminator/**        # PR 2/2: sim + directional caption bridge
  - apps/web/src/flags/terminator-weather.ts
  - apps/web/src/flags/terminator-weather.test.ts
  - apps/web/src/flags/terminator-weather.browser.test.ts
depends_on:
  - light
  - light-artificial
  - worldgen-terrain
  - sim-core
  - sim-ring-thermals
  - audio-soundscape
critical_path: false
size: M
design:
  - 01-physics-and-scale.md
  - 02-star-and-day-night.md
  - 23-weather-atmosphere-water.md
  - 25-audio.md
---

## Goal

Bring Ringworld-native **Shadow-Square Terminator Microclimates** (`#1106`, `docs/design/23-weather-atmosphere-water.md`) to Arcward strictly behind `?flags=terminator-weather` (`OFF` by default, zero `@arcward/core` edits, `0.000 ms` when off). Because a ringworld has no planetary Hadley circulation, weather is driven directly by sweeping shadow edges (`squares`, `orbital`, `artificial`), local climate moisture, and rim walls: emerging into morning light creates ground-hugging **dawn mist** and specular **dew glint**, while entering shadow drives sharp sinking **dusk gusts** and cool haze. Evaluating the microclimate deterministically as `f(spec, pos, timeS)` ensures identical weather across multiplayer peers and shareable world links.

## Consumes

- `@arcward/core` (read-only, zero contract edits): `RingPos`, `RingSpec`, `floorMod`, `TILE_BASE_M`.
- `@arcward/light` (read-only): `createLightSample`, `dayFractionAt`, `dayLengthS`, `duskDurationS`, `lightAtInto`.
- `@arcward/worldgen` (read-only): `climateInto`, `createClimateSample`, `ClimateSample`.
- `@arcward/obs` (read-only): low-frequency `obs.event('weather_terminator.phase', { phase })` on phase transitions only (zero coordinates, zero per-tick spam).
- `@arcward/sim` internals (read-only): `System`, `World` (`packages/sim/src/core/types.ts`), `airDensityAt`, `craftAirThicknessM`, `ringOmegaRadS`, `safeGravityG` (`packages/sim/src/craft/physics.ts`), `EARTH_SCALE_HEIGHT_M` (`packages/sim/src/craft/tuning.ts`), `isFiniteRingPos` (`packages/sim/src/player/capsule.ts`), `isFullRingSpec` (`packages/sim/src/player/system.ts`), `getArtificialRepairedMask` (`packages/sim/src/survey/artificial-state.ts`), `sharedRingContext` (`packages/sim/src/water/state.ts`).

## Produces

2-PR split so the pure deterministic sim microclimate solver lands independently before render/audio/web flag wiring:

### PR 1/2 — Deterministic Terminator Microclimate solver & sim system (`packages/sim`)

Additive exports from `packages/sim/src/index.ts` backed by `packages/sim/src/weather-terminator/**`:

- **Types & tuning (`packages/sim/src/weather-terminator/types.ts`):**
  - `TERMINATOR_WEATHER_FLAG = 'terminator-weather'`.
  - `TerminatorWeatherPhase = 'none' | 'dawn' | 'dusk'`.
  - `TerminatorMicroclimateSample`: `{ phase, penumbra, mistDensity, mistHeightM, dewGlint, gustMps, gustS, gustU, airDensity, moisture, audioGustLevel }`.
  - `TerminatorWeatherTuning`, `DEFAULT_TERMINATOR_WEATHER_TUNING`, `TerminatorClimateProvider`.
- **Allocation-free solver (`packages/sim/src/weather-terminator/field.ts`):**
  - `createTerminatorMicroclimateSample()`.
  - `evaluateTerminatorMicroclimateInto(spec, absS, u, heightM, aglM, timeS, opts?, out?)`: pure deterministic function `f(spec, pos, timeS)` across `squares`, `orbital`, and `artificial` light schemes (with brownout-flicker rejection on degraded artificial rings, `repairedMask` support, exact `0` in vacuum or above atmosphere ceiling, moisture-weighted dawn mist and dew glint, dusk cooling front gusts, and rim-wall downslope enhancement; zero `ringClass` branching, zero `Date.now()`, zero `Math.random()`).
- **Per-world runtime & auto-discovered sim system (`packages/sim/src/weather-terminator/{state,system}.ts`):**
  - Auto-discovered `system` (`name: 'weather-terminator'`, `order: 224`, after `echo-stones` `222`; O(1) zero-allocation no-op when `?flags=terminator-weather` is absent).
  - Imperative APIs: `terminatorWeatherEnabled(world)`, `getTerminatorWeatherState(world)`, `setTerminatorWeatherClimateProvider(world, provider)`, `stepTerminatorWeather(world)`.

### PR 2/2 — Fullscreen depth-aware render pass and `?flags=terminator-weather` (`packages/render`, `apps/web`)

- Auto-discovered `TerminatorWeatherPass` (`packages/render/src/weather-terminator/**`, `PASS_ORDER.clouds + 15`, depthless `sharedColorPass` coalescing, explicit reversed-Z `textureLoad(depthTex)`, analytical height-slab dawn mist, specular ground dew glint, dusk cooling-front haze, `0` draws at noon/midnight/vacuum).
- Lazy `apps/web/src/flags/terminator-weather.ts` + `apps/web/src/weather-terminator/boot.ts` evaluating `@arcward/sim` `evaluateTerminatorMicroclimateInto` against live view/climate and emitting WCAG 2.2 AA directional captions (`AUDIO_SOUNDSCAPE_CUE_EVENT`) (`0` bytes / `0 ms` on default pages).

## Steps

1. **PR 1/2 — Sim unit & budget tests first (`packages/sim/src/weather-terminator/weather-terminator.test.ts`):**
   - Test all 3 light schemes (`squares`, `orbital`, `artificial` + brownout immunity + `repairedMask`), dawn mist & dew glint vs dusk gusts, climate moisture sensitivity, rim-wall downslope contribution, vacuum/altitude/non-finite/large-timestamp (`1e15 s`) guards, system auto-discovery (`order: 224`), flag dormancy, and `@arcward/perfkit` `measureBudget` CPU budgets (`< 0.02 ms` evaluation, `< 0.005 ms` idle tick, `< 0.02 ms` active tick, `10x` CI guard per `AGENTS.md` Rule 9).
   - Implement `packages/sim/src/weather-terminator/{types,field,state,system}.ts` + additive `packages/sim/src/index.ts`.
2. **PR 2/2 — Render/audio bridge & lazy flag (`packages/render`, `apps/web`):**
   - Wire `getTerminatorWeatherState` / `evaluateTerminatorMicroclimateInto` to ambient haze/dew & soundscape wind-gust intensity strictly behind `?flags=terminator-weather` with Node + headless Chromium tests and live Cloudflare Preview verification.

## Definition of done

- Both PRs pass `node tools/check/src/cli.ts`, `pnpm check`, and all Node + headless Chromium tests with zero raw `performance.now()` timing assertions (`measureBudget` only).
- Strictly behind `?flags=terminator-weather` (`OFF` by default), zero edits to `packages/core` or `pnpm-lock.yaml`, zero `ringClass` branching, zero `Date.now()` / `Math.random()`.
- CPU budgets (via `@arcward/perfkit` `measureBudget`, `10x` Rule 9 CI guard):
  - `evaluateTerminatorMicroclimateInto`: `< 0.02 ms` real budget
  - `stepTerminatorWeather` idle (flag off): `< 0.005 ms` real budget
  - `stepTerminatorWeather` active (flag on): `< 0.02 ms` real budget

## Out of scope

- Full global fluid simulation or precipitation/lightning storms (deferred to later M2/M3 weather passes per `23-weather-atmosphere-water.md` W1/W3).
- Survival thermal exposure / hypothermia mechanics (deferred to survival mode).
