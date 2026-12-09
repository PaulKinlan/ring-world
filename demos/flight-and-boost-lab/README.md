# Ringworld Flycycle & Ship Boost Physics Lab

**The question:** How sharply do spinward vs anti-spinward launch vectors alter effective centripetal gravity (`v^2 / R`), Coriolis drift (`2 * omega * dv`), and ballistic chord apex altitudes across Walk (`5 m/s`), Kzinti Flycycle (`90 m/s`), and Orbital Ship (`600–1,600 m/s`) speeds on Great, Small, and Bishop Ringworlds?

## How to run it

- **Interactive browser lab (via Vite from repo root):**
  ```sh
  pnpm exec vite demos/flight-and-boost-lab
  ```
- **Automated unit & physics suite (`node --test`):**
  ```sh
  node --test demos/flight-and-boost-lab/lab.test.ts
  ```

## What we measured & learned

- **Spinward vs Anti-Spinward asymmetry grows dramatically as `R` shrinks (`Bishop` `1,000 km`, `v_rim = 3,131.6 m/s`, `1.0g`):**
  - At `600 m/s` @ `25°`: **anti-spinward** drops `g_eff` to **`0.683 g`** (reaching **`4.55 km`** apex), while **spinward** raises `g_eff` to **`1.377 g`** (**`2.24 km`** apex — less than half the altitude).
  - At `-3,132 m/s` anti-spinward, centripetal spin cancels completely (`0.00 g`), enabling sustained orbital hover inside the rimwalls (`102 km` for scale height `H = 8.5 km`).
- **Deterministic `@arcward/detmath` throughput (`Node v25.3.0`):**
  - `500` 32-step `@arcward/detmath` boost trajectories evaluated in **`2.63 ms`** (`5.27 µs` per trajectory).
