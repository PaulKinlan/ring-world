# Log: perf(sim,web) lazy-load `upcoming/forecast` and move opt-in `atlas` out of `sim-boot` (#6350)

- **Branch:** `antigravity/perf-6350-sim-boot-forecast-atlas-lazy` (from `origin/main@8ab1ebe18`)
- **Issue:** `#6350` (follow-up to `#6309` / `#6318`, `#5374`)
- **Role:** `[antigravity m4-bundle]`

## Baseline (`origin/main@cfe029180` / `8ab1ebe18`)

- `sim-boot` static closure (`8` chunks): `879,777 B` raw / `337,815 B` gz
  - `worldgen-shared`: `327,582 B` raw / `125,497 B` gz (`73` modules)
  - `layers`: `202,472 B` raw / `80,965 B` gz (`37` modules)
  - `sim-shared`: `183,665 B` raw / `65,789 B` gz (`61` modules)
  - `sim-boot` entry: `59,062 B` raw / `21,865 B` gz

## Plan & Measurements

_(To be recorded after implementing splits and measuring `sim-boot` raw/gz + `bench:lifecycle` `coldParseMs`.)_
