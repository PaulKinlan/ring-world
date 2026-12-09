# Ringworld Builder Hyper-Transit & Coriolis Banking Simulator

## Question Answered

How do evacuated maglev brachistochrone transit lines (`0.5 g / 1.0 g / 2.0 g`), Coriolis sidewall cant angles (`datan2(2 * omega * v_cross, g_eff)`), and spinward/anti-spinward effective-g shifts behave across **Great (`153M km`)**, **Small (`5,000 km`)**, and **Bishop (`1,000 km`)** Ringworlds?

## What It Shows

This standalone Rule-6 simulator computes continuous brachistochrone flip-burn kinematics (`T = 2*sqrt(d/a)`, `v_peak = sqrt(a*d)`) and rotating-frame dynamics strictly via `@arcward/detmath` (`clamp`, `datan2`, `dcos`, `dsin`, `dsqrt`, `floorMod`):

- **Coriolis Sidewall Banking (`90°` Cross-Ring Track):** Because angular velocity `omega = v_spin / R` scales inversely with `sqrt(R)`, cross-ring travel on tight Small (`omega = 1.40e-3 rad/s`) and Bishop (`omega = 3.13e-3 rad/s`) rings requires dramatic **`60.8°` and `63.4°` sidewall banking** (`17.54` and `19.61 m/s^2` Coriolis!), compared to just **`2.9°`** (`0.50 m/s^2`) across `100,000 km` at `31.32 km/s` on Great Ring.
- **Spinward vs. Anti-Spinward Weight Shift:** On Small (`4,000 km` at `1 g`, `v_peak = 6.26 km/s`) and Bishop (`1,000 km` at `1 g`, `v_peak = 3.13 km/s`), heading **Spinward (`0°`)** amplifies floor weight to `3.589 g` and `4.000 g`, while heading **Anti-Spinward (`180°`)** cancels ring spin down to `0.011 g` on Small and **`0.000 g` complete spin-cancel** on Bishop!

## Verified Measurements (`simulateBuilderTransit`, `1.0 g` Regime)

| Preset | Route (`km`) | Bearing | Duration | Peak Speed | Net Energy (`88%` regen) | Coriolis (`m/s^2`) | Max Bank | Floor `g` Range |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Great (`153M km`) | `100,000` | `0°` Spin | `6,386.6 s` | `31.32 km/s` | `3,350.61 kWh/pax` | `0.00` | `0.0°` | `1.000–1.052 g` |
| Great (`153M km`) | `100,000` | `90°` Cross | `6,386.6 s` | `31.32 km/s` | `3,350.61 kWh/pax` | `0.50` | `2.9°` | `1.000 g` |
| Great (`153M km`) | `100,000` | `180°` Anti | `6,386.6 s` | `31.32 km/s` | `3,350.61 kWh/pax` | `0.00` | `0.0°` | `0.950–1.000 g` |
| Small (`5,000 km`) | `4,000` | `0°` Spin | `1,277.3 s` | `6.26 km/s` | `134.02 kWh/pax` | `0.00` | `0.0°` | `1.000–3.589 g` |
| Small (`5,000 km`) | `4,000` | `90°` Cross | `1,277.3 s` | `6.26 km/s` | `134.02 kWh/pax` | `17.54` | `60.8°` | `1.000 g` |
| Small (`5,000 km`) | `4,000` | `180°` Anti | `1,277.3 s` | `6.26 km/s` | `134.02 kWh/pax` | `0.00` | `0.0°` | `0.011–1.000 g` |
| Bishop (`1,000 km`) | `1,000` | `0°` Spin | `638.7 s` | `3.13 km/s` | `33.51 kWh/pax` | `0.00` | `0.0°` | `1.000–4.000 g` |
| Bishop (`1,000 km`) | `1,000` | `90°` Cross | `638.7 s` | `3.13 km/s` | `33.51 kWh/pax` | `19.61` | `63.4°` | `1.000 g` |
| Bishop (`1,000 km`) | `1,000` | `180°` Anti | `638.7 s` | `3.13 km/s` | `33.51 kWh/pax` | `0.00` | `0.0°` | `0.000–1.000 g` (`spinCancelRisk`) |

## How to Run

- **Unit & Lifecycle Tests:**
  ```sh
  node --test demos/builder-transit-sim/lab.test.ts
  ```
- **Interactive Browser View:** Serve via any repo Vite dev server (for example `pnpm --filter @arcward/web dev` and open `/demos/builder-transit-sim/index.html`, or run `pnpm exec vite` from repo root).
