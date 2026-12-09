# Ringworld Sky, Arch Luminance & Atmosphere Optics Lab

## Question Answered

How do atmospheric scale height (`H = 8.5 km / g`), Rayleigh spectral extinction, Henyey-Greenstein Mie aerosol haze, and Ringworld Shadow-Square / Orbital day phases govern zenith sky color and the exact crossover altitude where the overhead Ringworld Arch outshines atmospheric airglow?

## What It Shows

This standalone Rule-6 lab computes vertical atmosphere profiles across `0..80 km` powered by `@arcward/light` (`lightAtInto`, `timeForDayFraction`, `dayLengthS`) and `@arcward/detmath` (`clamp`, `dexp`, `dpow`, `dsqrt`, `floorMod`, `lerp`):

- **Daytime Arch Crossover Altitude:** On **Great Ring (`Noon 0.50`, `H = 8.5 km`, `0.30°` Arch width)**, dense lower-atmosphere Rayleigh scattering (`rayleighBlue = 0.424`) dims the sunlit Arch to `0.49x` contrast at sea level (`0 km`); climbing past the **`6 km`** crossover lifts Arch contrast to `2.21x` at `12 km` (`rgb(4, 9, 36)`) and `15.29x` at `50 km`.
- **Day/Night Contrast Inversion on Orbital & Track-Sun Rings:** On **Small (`1.83°` Arch)** and **Bishop (`14.32°` Arch, `0.85 g` -> `H = 10.0 km`)**, local Midnight (`0.00`) places the opposite Arch `180°` overhead in full sunlight (`4.26x` and `5.38x` contrast even at sea level), whereas local Noon (`0.50`) turns the opposite Arch dark (`crossoverAltitudeKm = 28 km` and `32 km`).

## Verified Measurements (`sampleSkyOpticsProfile`)

| Preset | Phase | Alt (`km`) | `H` (`km`) | Arch Width | Crossover | Rayleigh B | Arch Rad | Contrast | Zenith RGB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Great (`squares`) | `0.50` | `0` | `8.5` | `0.30°` | `6 km` | `0.424` | `0.102` | `0.49x` | `15, 36, 124` |
| Great (`squares`) | `0.50` | `12` | `8.5` | `0.30°` | `6 km` | `0.126` | `0.119` | `2.21x` | `4, 9, 36` |
| Great (`squares`) | `0.50` | `50` | `8.5` | `0.30°` | `6 km` | `0.002` | `0.122` | `15.29x` | `4, 7, 14` |
| Small (`orbital`) | `0.00` | `0` | `8.5` | `1.83°` | `0 km` | `0.056` | `0.116` | `4.26x` | `4, 7, 17` |
| Small (`orbital`) | `0.50` | `50` | `8.5` | `1.83°` | `28 km` | `0.001` | `0.008` | `1.03x` | `4, 7, 14` |
| Bishop (`track-sun`) | `0.00` | `0` | `10.0` | `14.32°` | `0 km` | `0.059` | `0.151` | `5.38x` | `4, 7, 19` |
| Bishop (`track-sun`) | `0.50` | `50` | `10.0` | `14.32°` | `32 km` | `0.004` | `0.010` | `1.30x` | `4, 7, 14` |

## How to Run

- **Unit & Lifecycle Tests:**
  ```sh
  node --test demos/sky-and-atmosphere-optics-lab/lab.test.ts
  ```
- **Interactive Browser View:** Serve via any repo Vite dev server (for example `pnpm --filter @arcward/web dev` and open `/demos/sky-and-atmosphere-optics-lab/index.html`, or run `pnpm exec vite` from repo root).
