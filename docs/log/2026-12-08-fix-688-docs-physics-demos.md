# 2026-12-08: Design physics & demos audit (#688)

**Tool / model:** Antigravity (Gemini 4 Neon)  
**Issue:** #688  
**Branch:** `antigravity/fix-688-docs-physics-demos`

## What was checked

Audited all physical figures across `docs/design/*.md`, `packages/content/src/{ring,star}-classes/*.json`, and `packages/ringspec/src/` against `AGENTS.md` Rule 7, and audited `demos/` against `AGENTS.md` Rule 6.

### Verified figures (no change needed)

Using `g0 = 9.80665 m/s^2`, `Earth area = 510,072,000 km^2`, `AU = 1.495978707e11 m`, `R_sun = 6.957e8 m`:

| Ring class | `r` (km) | `w` (km) | `v` (km/s) | `T` | Area | Rise 100 km / 1,000 km | Overhead arch |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Great | 153,000,000 | 1,600,000 | 1,224.92 (doc: 1,225) | 9.08 d (doc: 9.1 d) | 3.02M Earths (doc: 3M) | 3.27 cm / 3.27 m (doc: 3 cm / 3 m) | 0.300 deg (doc: 0.3) |
| Orbital | 1,860,000 | 6,000 | 135.06 (doc: 135) | 24.04 h (doc: 24 h) | 137.47 Earths (doc: 137) | 2.69 m / 268.8 m (doc: 2.7 m / 270 m) | 0.092 deg (doc: 0.1) |
| Small | 5,000 | 320 | 7.002 (doc: 7) | 74.77 min (doc: 75 min) | 1.97% Earth (doc: 2%) | 1.00 km / 100.0 km (exact 99.67 km) | 1.83 deg (doc: 1.8) |
| Bishop | 1,000 | 500 | 3.132 (doc: 3.13) | 33.44 min (doc: 33.4 min) | 0.62% Earth (doc: 0.6%) | 5.00 km / wraps (exact 459.7 km) | 14.32 deg / 14.25 exact (doc: 14) |
| Tuned | 100,000 | 20,000 | 31.32 | 5.57 h (doc: 5.6 h) | 24.64 Earths (doc: 25) | 50.0 m / 5.00 km | 5.73 deg (doc: 6) |

- Coriolis on small ring: `2 * omega * v / g = 0.200%` at `7 m/s` sprint (`01`), `0.428%` at `15 m/s` glider (`21`).
- IEEE 754 ULP at `9.6e11 m`: `65,536 m` (`f32`), `0.122 mm` (`f64`); at `4,096 m`: `0.488 mm` (`f32`) (`21`).
- Thunder delay at 10 km: `29.2 s` (`~30 s`) (`25`).
- Star-class JSONs (`yellow`, `orange`, `red`, `white`, `binary`): `typicalDistanceM` and `angularRadiusRad` within `0.0025%` of `sqrt(L) * AU` and `R / d`.
- Ring-class JSONs (`great`, `orbital`, `small`, `tuned`, `bishop`): every `rimWallHeightM[0]` exceeds `12 * H(minG)` (`H = 8.5 km / g`).
- `demos/m1-stand-on-the-ring`, `demos/proof-of-look`, and `demos/mobile-first-slice`: each folder has a standalone `README.md` with question, run instructions, answer, and all referenced screenshots/stills present; `demos/proof-of-look/src/main.js` ring constants (`R = 1e8, W = 2e7, wallH = 1e6`) match its README.

## What was fixed

1. **`docs/design/01-physics-and-scale.md`**: added the atmospheric scale-height / rim-wall formula (`H = 8.5 km * (g_0 / g)`, rim walls `>= 12 H`) and Greenhill self-buckling trunk-height scaling (`h_crit ~ (E d^2 / (rho g))^(1/3)`, giving `(g/g_0)^(-1/3)` at fixed diameter `d` and `(g/g_0)^(-1)` at fixed proportions `d/h`).
2. **`docs/design/12-living-world.md`**: fixed the self-contradictory "same trunk proportions" phrasing (which scales as `g^(-1)`, not `g^(-1/3)`, and contradicted spindly/squat growth) to "same trunk diameter", pointing to `01`.
3. **`docs/design/13-fast-travel.md`**: rounded walking time across a great ring's 1.6 million km width (`320,000 h = 36.505 yr`) to `37 years`, matching the nearest-integer rounding of all other table entries.
4. **`docs/design/23-weather-atmosphere-water.md`**: aligned rim wall scale-height requirement (`>= 12 H`, referencing `01`) with `packages/ringspec/src/constants.ts` and `packages/content/src/ring-classes/*.json`.
5. **`docs/design/README.md`**: added the missing `[12-living-world.md](12-living-world.md)` index entry.
6. **`demos/README.md`**: added the missing [`mobile-first-slice`](mobile-first-slice/README.md) demo entry.

## Checks

- `node tools/check/src/cli.ts`: PASS
- `git diff --stat`: docs-only (7 Markdown files)
