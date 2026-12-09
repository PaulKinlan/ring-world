# Kzinti Flycycle & Craft Boost-Envelope Garage

## Question Answered

> How do **Kzinti Flycycle**, **Personal Shuttle**, and **Orbital Skiff** thrust-to-weight, boost-burn thermal limits, and Ringworld spinward/antispinward Coriolis gravity envelopes compare across **Great / Small / Bishop** rings, and what tuning gives crisp No Man's Sky-style boost cadence without overshooting into orbital weightlessness?

## How to Run

- **Interactive UI:** Start the local Vite server (`pnpm dev` and open `/demos/kzinti-flycycle-garage/` or serve `demos/kzinti-flycycle-garage/index.html` with Vite).
- **Automated Verification (`@arcward/detmath` + `@arcward/perfkit`):**
  ```sh
  pnpm exec vitest run --dir demos/kzinti-flycycle-garage physics.test.ts
  ```

## What We Learned (Measured Numbers)

Using Rule-7 spin physics (`v_spin = sqrt(g0 * R)`, `g_eff = ((v_spin ± v_ground)^2) / (R * g0)`) evaluated via `evaluateCraftEnvelope()`:

| Ring Class | Spin Speed (`1 g`) | Kzinti Flycycle (`230 m/s`, `M 0.67`) | Personal Shuttle (`1,195 m/s`, `M 3.51`) | Orbital Skiff (`3,173 m/s`, `M 9.33`) |
| --- | --- | --- | --- | --- |
| **Great Ring (`153M km`)** | `1,224.92 km/s` | `0.9996 g` anti (`0.0%` loss) | `0.9980 g` anti (`0.2%` loss) | `0.9948 g` anti (`0.5%` loss) |
| **Small Ring (`5,000 km`)** | `7.00 km/s` | `0.9355 g` anti (`6.5%` loss) | `0.6878 g` anti (`31.2%` loss) | `0.2990 g` anti (`70.1%` loss, float warn) |
| **Bishop Ring (`1,000 km`)** | `3.13 km/s` | `0.8587 g` anti (`14.1%` loss) | `0.3823 g` anti (`61.8%` loss, float warn) | **`0.0002 g` anti (`100.0%` zero-g float)** |

- **Recommended NMS-Style Cadence (65% heat burst ceiling + passive radiator bleed):**
  - **Kzinti Flycycle (`TWR 2.15`, `cdA 0.42`):** **`4.5 s` boost burst / `3.6 s` cooldown** (`M 0.67`, `230 m/s`) — loses at most `14.1%` apparent weight antispinward on a Bishop Ring, avoiding accidental zero-g float.
  - **Personal Shuttle (`TWR 1.85`, `cdA 1.90`):** **`5.8 s` boost burst / `4.8 s` cooldown** (`M 3.51`, `1,195 m/s`) — stays firmly grounded on Great/Small rings (`0.2%–31.2%` loss) while entering sub-half-g (`0.3823 g`) on antispinward Bishop dashes.
  - **Orbital Skiff (`TWR 2.65`, `cdA 3.10`):** **`7.2 s` boost burst / `6.4 s` cooldown** (`M 9.33`, `3,173 m/s`) — deliberately reaches the **`3.13 km/s` zero-g antispinward crossover** on Bishop rings (`0.0002 g`) for orbital skimming.
- **CPU Budget:** `evaluateCraftEnvelope()` measured **`0.00211 ms/call`** (`factor=1.00`, `4/4` tests passing in `Vitest`).
