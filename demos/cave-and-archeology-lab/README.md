# Ringworld Underground Caves, Scrith Bedrock & Builder Archeology Lab

## Question Answered

How do geological overburden depth, `@arcward/light` Starwell skylight shafts, subterranean water tables, and the `30 m` Scrith floor foundation govern chamber illumination, Sabine RT60 decay, standing-wave cavity modes, and Echo-Stone Builder glyph harmonic intervals?

## What It Shows

This standalone Rule-6 lab couples subterranean geological cross-sections (`Topsoil -> Limestone/Basalt Cavern -> Subterranean Water Table -> 30 m Scrith Bedrock`) with `@arcward/light` Starwell illumination (`lightAtInto`, `timeForDayFraction`, `dayLengthS`) and `@arcward/detmath` cavity acoustics (`computeCaveSpeedOfSound`, Rayleigh 3D eigenmodes, Sabine RT60):

- **Starwell Skylight Shaft Penetration:** At Solar Noon (`0.50`), shallow `52 m` Bishop vaults pass `78,930 lux` down the Starwell shaft versus `47,746 lux` in `88 m` Small basalt tubes and `31,368 lux` in `145 m` Great Ring limestone karst; in Deep Umbra (`0.00`), skylight drops cleanly to `15–26 lux`.
- **Sabine RT60 & Mirror Scrith Foundation:** Despite a `53,504 m^3` limestone cavern on Great Ring having lower floor reflectivity than a compact `10,752 m^3` mirror-Scrith vault on Bishop Ring, both exhibit long `7.94 s` and `7.35 s` reverberation tails compared to porous basalt (`3.02 s`).
- **Echo-Stone Builder Glyphs:** Chamber height sets the fundamental vertical eigenmode projected into crystal chime registers (`1:1`, `3:2`, `2:1`, `8:3`, `pi:1`), tuning from `61.5–193.3 Hz` on Great Ring up to `97.1–259.0 Hz` on Small Ring.

## Verified Measurements (`analyzeCaveAndArcheology`, `1.0x` Vault, `42%` Water Table)

| Preset | Overburden | Volume (`m^3`) | `RT60` (`s`) | Noon / Terminator / Umbra Lux | Fundamental `(1,0,0)` | Glyph Band (`Hz`) |
| --- | --- | --- | --- | --- | --- | --- |
| Great Karst | `145 m` | `53,504` | `7.94 s` | `31,368 / 15,692 / 15` | `2.64 Hz` | `61.5–193.3` |
| Small Basalt | `88 m` | `10,584` | `3.02 s` | `47,746 / 1,542 / 21` | `4.05 Hz` | `97.1–259.0` |
| Bishop Scrith | `52 m` | `10,752` | `7.35 s` | `78,930 / 6,090 / 26` | `6.02 Hz` | `84.2–264.7` |

## How to Run

- **Unit & Lifecycle Tests:**
  ```sh
  node --test demos/cave-and-archeology-lab/lab.test.ts
  ```
- **Interactive Browser View:** Serve via any repo Vite dev server (for example `pnpm --filter @arcward/web dev` and open `/demos/cave-and-archeology-lab/index.html`, or run `pnpm exec vite` from repo root).
