# Ringworld Physics, Spin-Gravity & Eclipse Explorer

**The question:** How do Ringworld scale, ground curvature, overhead arch width, craft spinward/anti-spinward apparent gravity (`v^2 / R`), Coriolis deflection, atmospheric rimwall scale height (`12 * H`), and real `@arcward/light` shadow-square vs. orbital daylight timelines trade off across all 5 Arcward ring classes (`great`, `orbital`, `tuned`, `small`, `bishop`)?

**How to run it:**

1. **Interactive Canvas 2D Explorer (Vite):**
   ```sh
   pnpm exec vite demos/ringworld-physics-explorer
   ```
   Open the served URL to inspect cross-section arch geometry, `@arcward/light` `sunVisible` timelines, craft speed delta-g/Coriolis vectors, and one-click deep links into `https://arcward.app` (`?flags=eclipse-watch,arch-lens,photo-mode`).
2. **Rule-7 Physics & `@arcward/light` Verification (`node --test`):**
   ```sh
   node --test demos/ringworld-physics-explorer/explorer.test.ts
   ```

## What We Found (Rule-7 Checked Values)

Evaluated via `demos/ringworld-physics-explorer/physics.ts` against `docs/design/01-physics-and-scale.md` and `@arcward/light`:

| Preset | Spin Speed | Rotation Period | Rise @ `100 km` | Overhead Arch Width | Ship (`600 m/s`) Delta-g (Spin / Anti) | Light Scheme |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| **Great** (`1.53e11 m`) | `~1,225 km/s` | `~9.1 days` | `0.03 m` | `~0.30°` | `+0.001g / -0.001g` | `squares` (`20` shadow plates) |
| **Orbital** (`1.86e9 m`) | `~135 km/s` | `~24.0 h` | `~2.7 m` | `~0.1°` | `+0.009g / -0.009g` | `orbital` (`tilt 0.22 rad`) |
| **Tuned** (`1.0e8 m`) | `~31.3 km/s` | `~5.6 h` | `50.0 m` | `~5.73°` | `+0.039g / -0.038g` | `orbital` (`5.6 h` day) |
| **Small** (`5.0e6 m`) | `~7.0 km/s` | `~75 min` | `~1.0 km` | `~1.8°` | `+0.179g / -0.164g` | `orbital` (`75 min` day) |
| **Bishop** (`1.0e6 m`) | `~3.13 km/s` | `~33.4 min` | `~5.0 km` | `~14°` | **`+0.420g / -0.346g`** | `orbital` (`33.4 min` day) |

- **Atmospheric rimwall scale height (`1 g`):** `H = 8,500 m`, `12 * H = 102,000 m` (`102 km`), regardless of ring diameter (`docs/design/01-physics-and-scale.md`).
- **Solar angular distance insight:** An orbital class ring (`small` / `bishop` / `tuned` / `orbital`) sits ~`1 AU` (`1.496e11 m`) from its star (`0.27°` solar radius), whereas a star-centered `great` ring's solar radius scales inversely with `radiusM` (`6.957e8 / R`) and uses inner shadow squares for day/night cycles.
- **Craft apparent gravity:** On a `great` ring, even a `600 m/s` ship produces `< 0.001g` centrifugal shift, whereas on a `1,000 km` Bishop ring spinward vs. anti-spinward flight shifts apparent gravity by `+0.420g` vs. `-0.346g` and experiences `3.76 m/s²` Coriolis acceleration.

## Try Live in Arcward (`?flags=eclipse-watch,arch-lens,photo-mode`)

- [Great Ring (`t=0.40`, Morning Arch)](https://arcward.app/r/amber-hollow?class=great&t=0.400&look=0,40&flags=eclipse-watch,arch-lens,photo-mode)
- [Small Ring (`t=0.40`, Curving Horizon)](https://arcward.app/r/amber-hollow?class=small&t=0.400&look=0,40&flags=eclipse-watch,arch-lens,photo-mode)
- [Bishop Ring (`t=0.40`, Broad Overhead Arch)](https://arcward.app/r/amber-hollow?class=bishop&t=0.400&look=0,40&flags=eclipse-watch,arch-lens,photo-mode)
