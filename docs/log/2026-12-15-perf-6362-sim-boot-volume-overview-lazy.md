# Log: perf(sim,web) lazy-load worldgen volume & overview in digging/survey (#6362)

- **Branch:** `antigravity/perf-6362-sim-boot-volume-overview-lazy` (from `origin/main@9b0adf750`)
- **Issue:** `#6362` (follow-up to `#6350`, `#5374`)
- **Role:** `[antigravity m4-bundle]`

## Baseline (`origin/main@9b0adf750`)

- `sim-boot` static closure (`8` chunks): `680,275 B` raw / `262,544 B` gz
  - `worldgen-shared`: `172,020 B` raw / `66,776 B` gz
  - `layers`: `202,475 B` raw / `80,858 B` gz
  - `sim-shared`: `154,082 B` raw / `55,664 B` gz
  - `core-shared`: `74,073 B` raw / `30,152 B` gz
  - `sim-boot` entry: `44,702 B` raw / `15,579 B` gz
  - `audio-light-shared`: `32,077 B` raw / `12,897 B` gz

## Measurements

_(In progress.)_
