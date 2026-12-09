---
id: worldgen-weather
title: "Deterministic ring weather field weatherAt(ctx, pos, timeS)"
milestone: M3
wave: 16
package: packages/worldgen
owns:
  - packages/worldgen/src/weather/**
  - packages/worldgen/golden/1-dev/weather.json
depends_on: [worldgen-terrain, worldgen-overview, worldgen-notable-features]
critical_path: true
size: M
design:
  - 01-physics-and-scale.md
  - 03-procedural-generation.md
  - 23-weather-atmosphere-water.md
  - 30-accessibility.md
---

## Goal

Implement the pure, deterministic, time-varying Ringworld weather function `weatherAt(ctx, pos, timeS, light?)` and reusable allocation-free `weatherInto(...)` (plan `2026-12-09-future-milestones.md` Wave M3-C, decision `2026-12-08-weather-function-of-time`) inside `@arcward/worldgen` (Layer 4). Every weather quantity—precipitation kind/rate, horizontal wind vector, cloud cover, visibility haze, storm cell distance, and seasonal phase—is a pure function of `(RingContext, RingPos, timeS)` plus optional caller-supplied irradiance `(lit, litGradS)` from `@arcward/light`, guaranteeing identical weather across links with the same `t`, across multiplayer clients, and between the overhead arch and local near-field renderers, with zero new package dependencies and zero `packages/core` edits.

## Consumes

- From `@arcward/core` (existing, zero changes): `RingPos`, `RingSpec`, `TILE_BASE_M`, `floorMod`.
- From `@arcward/detmath` (existing): `clamp`, `dcos`, `dexp`, `dsin`, `dsqrt`, `smoothstep` (strict determinism ban on `Math.sin`/`Math.cos`/`Math.exp`/`Math.pow`).
- From `@arcward/noise` (existing): `fbm2` (advected ring-periodic 2D noise over `(s, u)` with time-shifted drift and phase blending across `circumferenceM`; `@arcward/noise` is 2D-only).
- From `@arcward/rng` (existing): `deriveSeed`, `hash2`, `seed32`, `toUnit`.
- From `@arcward/worldgen` (existing internal modules):
  - `RingContext` (`packages/worldgen/src/context/ring-context.ts`)
  - `climateAt`, `climateInto`, `createClimateSample`, `ringClimate` (`packages/worldgen/src/climate/climate.ts`)
  - `evalRimHeight`, `heightAt` (`packages/worldgen/src/terrain/layers.ts`)
- From `@arcward/perfkit` (existing devDep): `measureBudget`.
- **Layer 4 boundary note:** `@arcward/worldgen` (Layer 4) MUST NOT import sibling Layer 4 `@arcward/light`. Instead, `weatherAt` accepts an optional plain `WeatherLightHint { lit: number; litGradS: number }` (defaulting to `{ lit: 1, litGradS: 0 }` when omitted), which Layer 5 `@arcward/sim` and Layer 6 `@arcward/render` populate from `@arcward/light`'s `lightAt(...)`.

## Produces

- Exported from `packages/worldgen/src/weather/index.ts` and additively re-exported from `packages/worldgen/src/index.ts`:
  - `WEATHER_FLAG = 'weather'`
  - `PrecipKind = 'none' | 'rain' | 'snow' | 'dust'`
  - `WeatherLightHint`: `{ readonly lit: number; readonly litGradS: number }` (normalized `[0, 1]` irradiance and signed `d(lit)/ds` in `m^-1` across a shadow-plate or orbital terminator)
  - `WeatherSample`:
    - `precipKind: PrecipKind`
    - `precipRate: number` (`0..1` normalized intensity, `0` when `precipKind === 'none'`)
    - `windS_mps: number`, `windU_mps: number` (local horizontal wind in m/s; positive `S` spinward, positive `U` across-ring)
    - `cloudCover: number` (`0..1` total sky coverage matching arch/near cloud field)
    - `visibilityM: number` (meteorological visibility in metres, `400 m` in dense storm/fog up to `120,000 m` in crisp post-rain air)
    - `stormCellDistM: number` (distance in metres to nearest active convective/rim storm core; `Infinity` when calm)
    - `seasonPhase: number` (`[0, 1)` deterministic ring-seasonal cycle)
    - `tempC: number` (instantaneous air temperature modulated around `climate.tempC` by `lit`, `seasonPhase`, and altitude lapse `-6.5 °C/km`)
    - `airDensity: number` (`exp(-max(0, h) / H)` with `H = 8,500 * (9.80665 / g)` where `g` is in `m/s^2`, equivalently `8,500 / gravityG`, matching `01-physics-and-scale.md`)
  - `createWeatherSample(): WeatherSample`
  - `weatherInto(ctx: RingContext, pos: RingPos, timeS: number, out: WeatherSample, light?: WeatherLightHint): WeatherSample`
  - `weatherAt(ctx: RingContext, pos: RingPos, timeS: number, light?: WeatherLightHint): WeatherSample`
  - `sampleWeatherBand(ctx: RingContext, width: number, height: number, timeS: number, outCloud: Uint8Array, outPrecip: Uint8Array): void` (coarse ring-wide coverage band for arch cloud & terminator banding in `render-sky` / `render-clouds`, zero heap allocation when caller reuses buffers).

## Physical Model (`23-weather-atmosphere-water.md` & `01-physics-and-scale.md`)

1. **Climate baseline:** Anchored to `climateInto(ctx, sNorm, uNorm, climate, pos.h)` (with normalized `sNorm in [0, 1)`, `uNorm in [-1, 1]`) so long-term average rainfall/temperature never drifts from rivers (`35`) or flora (`12`).
2. **Terminator frontal band:** Where `|light.litGradS|` is high (shadow-square or orbital dawn/dusk edge), thermal contrast boosts cross-terminator wind (`+4..12 m/s`) and frontal cloud cover (`+0.15..0.35`), forming the signature ringworld terminator cloud lines visible on the arch.
3. **Rim-wall air piling & downslope winds:** Within `8 * H` (`~68 km` at `1 g`) of `|u| = widthM / 2`, air banks against the `>= 12 H` rim walls, increasing cloud cover and driving steady katabatic downslope flow toward the ring centerline.
4. **Advected synoptic & mesoscale cells:** Two octaves of ring-periodic (`s mod circumferenceM`) advected noise moving along the ring's seeded prevailing wind direction (`ringClimate` wind sign), scaled by `climate.wetness` so deserts yield dry gusts/dust (`wetness < 0.2`) while wet coasts yield frequent rain showers (`wetness > 0.6`), transitioning smoothly to `snow` when `tempC <= 0.5 °C`.
5. **High-altitude thin air:** Above `5 * H` (`42.5 km` at `1 g`), `airDensity < 0.007`, suppressing precipitation and haze cleanly to `0` (`visibilityM` unbounded).
6. **Non-hazardous explore default:** Pure read-only environmental field; lightning intensity (for downstream `render-weather`) is never emitted as a raw strobe signal here and downstream flash effects remain bounded by `30-accessibility.md` / `tools/bench/src/flash.ts`.

## Steps

1. Write unit & golden tests first (`packages/worldgen/src/weather/weather.test.ts` and `golden.test.ts`):
   - Exact bit-for-bit determinism across repeated evaluations and across `s = 0` seam wrap on `bishop`, `small`, `tuned`, `orbital`, and `great` rings.
   - Monotonic physics invariants: wet provinces rain more often than desert provinces; `tempC <= 0 °C` precipitates `snow` rather than `rain`; rim-wall proximity raises cloud cover and inward wind; high `|litGradS|` raises terminator cloud/wind response; high altitude (`> 5 H`) suppresses precipitation.
   - Non-finite input guards (`NaN`/`Infinity` `timeS`, `h`, or `light` never emit `NaN` in `WeatherSample`).
   - CPU budget via `measureBudget` (`@arcward/perfkit`): `weatherInto` `< 2.0 us/sample` real (`20 us` CI 10x cap); `sampleWeatherBand(1024, 32)` `< 6 ms` real (`60 ms` CI 10x cap).
2. Implement `packages/worldgen/src/weather/{types,field,index}.ts` using `@arcward/detmath` only and commit `packages/worldgen/golden/1-dev/weather.json`.
3. Add additive re-exports in `packages/worldgen/src/index.ts` and verify full `@arcward/worldgen` Node + browser suites.

## Definition of done

- `node tools/check/src/cli.ts` passes (`layers, imports, determinism, task files, wgsl`).
- `@arcward/worldgen` `typecheck`, `lint`, and Node + Chromium tests pass with committed `golden/1-dev/weather.json`.
- `weatherInto` `< 2.0 us/sample` and `sampleWeatherBand(1024, 32)` `< 6 ms` verified via `measureBudget` and logged in `docs/log/YYYY-MM-DD-worldgen-weather.md`.
- Pure Layer 4 library with no visible UI/render change yet (noted in session log per `docs/tasks/README.md`); zero `packages/core` or `pnpm-lock.yaml` edits.

## Out of scope

- GPU rain/snow/dust-storm sheets, wet-surface shading, and cloud-cover modulation (downstream task `render-weather`, Wave M3-C).
- Rain/thunder/wind AudioWorklet synthesis (downstream task `audio-weather`, Wave M3-C).
- Survival cold/hypoxia hazards (Milestone M5, `sim-survival`).
