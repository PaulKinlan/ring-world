# Ringworld Shadow-Square Terminator Weather & Biome Ecology Atlas

## Question Answered

How do Ringworld Shadow-Square eclipse transitions, Spill-Mountain rain shadows, and orbital vs. artificial lighting schemes shape cross-ring weather fronts, biome belts, and Kzinti soaring glider thermal corridors across Great, Small, and Bishop ring scales?

## What It Shows

This standalone lab plots a 65-station cross-ring transect (`-W/2 .. +W/2`, North Rimwall to South Rimwall) powered directly by `@arcward/light` (`lightAtInto`, `timeForDayFraction`, `dayLengthS`, `duskDurationS`) and `@arcward/detmath` (`clamp`, `dcos`, `dexp`, `dsin`, `dsqrt`, `lerp`, `smoothstep`):

- **Shadow-Square Terminator Coupling:** Stepping between **Deep Umbra (`0.00`)**, **Dawn Terminator (`0.25`)**, **Solar Noon (`0.50`)**, and **Dusk Terminator (`0.75`)** reveals how sharp solar transitions generate baroclinic cooling/warming fronts (`coolingRate`), accelerating cross-ring wind shear (`40.4 m/s` peak on Great/Small at `0.75` vs `15.3 m/s` at noon) and Spill-Mountain condensation rainbands (`36.8 mm/h` peak on Great at `0.75` vs `14.0 mm/h` at noon).
- **Spill-Mountain Rain Shadow & Biomes:** Poleward moisture advection from the Equatorial Arch Sea hits the windward flanks of the Twin Spill Mountains (`|uNorm| ~ 0.60`), sustaining Terminator Cloud Forests (`moistureNorm >= 0.58`) while leaving drier leeward Rain-Shadow Scrub (`<= 0.34`) toward the Rimwall Glaciated Cliffs.
- **Kzinti Soaring Thermal Corridors:** At **Solar Noon (`0.50`)**, Great Ring thermals peak at `6.46 m/s` across `65%` of the ring width (`>= 2.2 m/s` glider sink threshold), rising to `9.50 m/s` (`71%` span) along terminator convergence fronts while collapsing to `1.74 m/s` (`0%` navigable span) inside Deep Umbra (`0.00`).

## Observed Transect Measurements (`sampleAtlasTransect`, cursor `uNorm = -0.46`)

| Preset | Day / Dusk Duration | Phase | `sunVisible` | Peak Wind (m/s) | Peak Precip (mm/h) | Peak Updraft (m/s) | Soaring Span |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Great Ring (`squares`) | 24.00 h / 2.84 h | `0.00` (Umbra) | `0.000` | `11.5` | `14.0` | `1.74` | `0%` |
| Great Ring (`squares`) | 24.00 h / 2.84 h | `0.50` (Noon) | `1.000` | `15.3` | `14.0` | `6.46` | `65%` |
| Great Ring (`squares`) | 24.00 h / 2.84 h | `0.75` (Dusk) | `0.500` | `40.4` | `36.8` | `9.50` | `71%` |
| Small Ring (`orbital`) | 12.00 h / 68.1 s | `0.50` (Noon) | `1.000` | `15.3` | `14.7` | `6.26` | `65%` |
| Small Ring (`orbital`) | 12.00 h / 68.1 s | `0.75` (Dusk) | `0.500` | `40.4` | `38.0` | `8.61` | `68%` |
| Bishop Ring (`track-sun`) | 8.00 h / 65.6 min | `0.50` (Noon) | `1.000` | `15.3` | `14.7` | `6.46` | `65%` |
| Bishop Ring (`track-sun`) | 8.00 h / 65.6 min | `0.75` (Dusk) | `0.092` | `38.8` | `38.0` | `8.65` | `68%` |

## How to Run

- **Unit & Lifecycle Tests:**
  ```sh
  node --test demos/ecology-and-weather-atlas/lab.test.ts
  ```
- **Interactive Browser View:** Serve via any repo Vite dev server (for example `pnpm --filter @arcward/web dev` and open `/demos/ecology-and-weather-atlas/index.html`, or run `pnpm exec vite` from repo root).
