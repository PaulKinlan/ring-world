# Flight & Boost Telemetry Lab

## Question Answered

> How do **Foot / Suit (`walk`)**, **Arcward Flycycle (`flycycle`)**, and **Pulse-Boost Ship (`ship`)** speed envelopes (`stall` / `nominal` / `boost` / `overspeed`), atmospheric scale height (`H = 8500 / g`), transonic slipstream shock threshold (`M >= 0.88` against local `c(h)`), Rule-7 `v^2 / R` apparent gravity & `2 * omega * dv` Coriolis deflection, and curated time-trial split targets compare across **Great / Small / Bishop** rings?

## How to Run

- **Interactive UI:** Start the local Vite server (`pnpm dev` and open `/demos/flight-and-boost-lab/` or serve `demos/flight-and-boost-lab/index.html` with Vite).
- **Automated Verification (`@arcward/detmath` + `@arcward/perfkit`):**
  ```sh
  pnpm exec vitest run --dir demos/flight-and-boost-lab flight-lab.test.ts
  ```

## What We Learned (Measured Numbers)

Evaluated via `evaluateFlightLab()` at `altitude = 1,200 m` (`H = 8,500 m`, `c(1,200 m) = 335.4 m/s`, `rho = 86.8%`), `throttle = 100%`, `Pulse Boost: ON`, travelling **antispinward** (`4/4` tests passing in Vitest):

| Ring Class | Foot / Suit (`51 m/s`, `M 0.15`) | Arcward Flycycle (`306 m/s`, `M 0.91`, shock ON) | Pulse-Boost Ship (`1,146 m/s`, `M 3.42`, shock ON) |
| --- | --- | --- | --- |
| **Great Ring (`153M km`)** | `0.9999 g`, Coriolis `-0.0008 m/s²` | `0.9995 g`, Coriolis `-0.0049 m/s²` | `0.9981 g`, Coriolis `-0.0184 m/s²`, Rim split `52.7 s (silver)` |
| **Small Ring (`5,000 km`)** | `0.9854 g`, Coriolis `-0.1439 m/s²` | `0.9144 g`, Coriolis `-0.8579 m/s²` | `0.6994 g`, Coriolis `-3.2102 m/s²`, Slalom split `23.2 s (gold)` |
| **Bishop Ring (`1,000 km`)** | `0.9675 g`, Coriolis `-0.3218 m/s²` | `0.8140 g`, Coriolis `-1.9183 m/s²` | `0.4020 g`, Coriolis `-7.1781 m/s²`, Chord split `35.1 s (silver)` |

- **Transonic Slipstream & Shock Rings (`M >= 0.88`):** **Arcward Flycycle** cleanly crosses `M 0.91` on pulse boost (`306 m/s` at `1,200 m`), activating Mach shock rings while remaining safely under `overspeedMps = 380 m/s`, whereas unboosted cruise (`145 m/s`, `M 0.43`) leaves only wingtip trails active.
- **Coriolis & Effective-G Divergence:** On **Bishop Ring (`1,000 km`)**, **Pulse-Boost Ship** antispinward boost drops apparent gravity by nearly `60%` (`0.4020 g`) with `-7.1781 m/s²` radial Coriolis acceleration — explaining why cockpit horizon & `v^2 / R` readouts are critical on smaller rings while negligible (`0.9981 g`) on **Great Ring**.
- **CPU Budget:** `evaluateFlightLab()` measured **`0.00382 ms/call`** (`factor=1.00` vs `0.050 ms` real budget, `0.50 ms` Rule-9 10x cap).
