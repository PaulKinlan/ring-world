# 360° Ringworld Orbital Map & Ballistic-Chord Transit Planner

## Question Answered

How do circular geometry, Shadow-Square illumination sectors, spin gravity, and vacuum ballistic chord trajectories compare across Great (`153M km`), Small (`5,000 km`), and Bishop (`1,000 km`) Ringworlds when routing between orbital stations?

## What It Shows

This standalone Rule-6 lab couples exact formulas from `docs/design/01-physics-and-scale.md` (`v = sqrt(g * r)`, `T = 2*pi*r / v`, surface arc `r * dPhi`, ballistic chord `2 * r * sin(dPhi / 2)`, apex sagitta drop `r * (1 - cos(dPhi / 2))`, and spin centrifuge `g_eff = (v_spin + v)^2 / (r * g0)`) with 72-sector `@arcward/light` illumination around all `360°`:

- **Great Ring Scale Gap:** Across a `90°` quadrant on the Great Ring (`v_spin = 1,224.915 km/s`), a `90 m/s` Flycycle arc (`240.33M km`) takes `2,670,353,756 s` (`84.6 years`), whereas a vacuum ballistic chord (`216.37M km`) at orbital speed drops `44.81M km` toward the central star and arrives in `176,644.6 s` (`49.1 hours`) under `0 g` microgravity coast. Chords wider than `179.48°` graze the central G-type star (`696,340 km` radius).
- **Small & Bishop Spin Centrifuge Shift:** Because `v_spin` is much lower on smaller rings, flying prograde at `90 m/s` noticeably raises felt gravity to `1.0259 g` on Small (`7.002 km/s`) and `1.0583 g` on Bishop (`3.132 km/s`), compared to `+0.01%` (`1.0001 g`) on Great Ring.

## Verified Physics Figures (`computeOrbitalSnapshot`)

| Preset | Angle `dPhi` | Surface Arc (km) | Chord Distance (km) | Apex Drop (km) | Flycycle (`90 m/s`) | Ballistic Chord | Flycycle `g_eff` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Great (`153M km`) | `18°` | `48,066,367.6` | `47,868,946.3` | `1,883,683.9` | `534,070,751 s` | `39,079.4 s` | `1.0001 g` |
| Great (`153M km`) | `90°` | `240,331,838.0` | `216,374,675.0` | `44,812,662.5` | `2,670,353,756 s` | `176,644.6 s` | `1.0001 g` |
| Small (`5,000 km`) | `90°` | `7,854.0` | `7,071.1` | `1,464.5` | `87,266 s` | `1,009.8 s` | `1.0259 g` |
| Bishop (`1,000 km`) | `90°` | `1,570.8` | `1,414.2` | `292.9` | `17,453 s` | `451.6 s` | `1.0583 g` |

## How to Run

- **Unit & Lifecycle Tests:**
  ```sh
  node --test demos/ringworld-orbital-map/lab.test.ts
  ```
- **Interactive Browser View:** Serve via any repo Vite dev server (for example `pnpm --filter @arcward/web dev` and open `/demos/ringworld-orbital-map/index.html`, or run `pnpm exec vite` from repo root).
