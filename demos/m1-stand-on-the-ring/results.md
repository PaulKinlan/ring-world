# M1 real-GPU check results (`m1-integration`)

- **Command:** `pnpm install && pnpm bench --gpu-check m1-integration`
- **Commit:** `9202f40e187e` (up-to-date `main` after PRs #258, #261, #262, #269, #270, #272)
- **Date:** 2026-12-08
- **Adapter:** `apple · metal-3`
- **GPU timestamp queries:** supported (real per-pass timestamps via PR #248)
- **Platform:** `darwin-arm64` · **Chrome:** `159.0.8154.6` · **Resolution:** `1920x1080`

## Budget summary (evaluated at p95)

| Metric | Budget | `great-noon-walk` | `great-dusk-climb` | `orbital-sunset-pan` | `small-ring-arch` | Status |
| --- | ---: | --- | --- | --- | --- | --- |
| `render.frame` (CPU) | 3.0 ms | p50 `0.84` / p95 `0.99` (PASS) | p50 `0.64` / p95 `0.94` (PASS) | p50 `0.79` / p95 `0.94` (PASS) | p50 `0.70` / p95 `1.07` (PASS) | **PASS (4/4)** |
| `gpu.sky` | 1.5 ms | p50 `1.28` / **p95 `2.49`** (OVER) | p50 `1.53` / **p95 `2.76`** (OVER) | p50 `1.54` / **p95 `2.31`** (OVER) | p50 `1.81` / **p95 `2.34`** (OVER) | **OVER (4/4)** |
| `gpu.terrain` | 4.0 ms | p50 `2.52` / **p95 `4.18`** (OVER) | p50 `2.51` / **p95 `4.22`** (OVER) | p50 `2.54` / p95 `3.91` (PASS) | p50 `1.13` / p95 `3.84` (PASS) | **OVER (2/4)** |
| `gpu.atmosphere` | 1.0 ms | p50 `0.66` / p95 `0.98` (PASS) | p50 `0.90` / **p95 `2.20`** (OVER) | p50 `0.62` / **p95 `1.09`** (OVER) | p50 `0.68` / **p95 `1.53`** (OVER) | **OVER (3/4)** |

### Failing budgets & observations (reported only; not fixed in this PR)

- **`gpu.sky` (budget 1.5 ms):** OVER at p95 on all 4 scenes (`2.31–2.76 ms`; p50 `1.28–1.81 ms`).
- **`gpu.terrain` (budget 4.0 ms):** OVER at p95 on `great-noon-walk` (`4.18 ms`) and `great-dusk-climb` (`4.22 ms`); PASS on `orbital-sunset-pan` (`3.91 ms`) and `small-ring-arch` (`3.84 ms`); p50 is `1.13–2.54 ms` across all four.
- **`gpu.atmosphere` (budget 1.0 ms):** OVER at p95 on `great-dusk-climb` (`2.20 ms`), `small-ring-arch` (`1.53 ms`), and `orbital-sunset-pan` (`1.09 ms`); PASS on `great-noon-walk` (`0.98 ms`); p50 is `0.62–0.90 ms` across all four.
- **Per-pass sums vs whole-frame 60 fps:** Summing the separate per-pass percentiles (`gpu.sky` + `gpu.terrain` + `gpu.atmosphere` + `gpu.tonemap`) gives `4.4–5.9 ms` (sum of p50s) and `8.5–11.6 ms` (sum of p95s), and `render.frame` measures render-worker CPU time only (`0.94–1.07 ms` p95), not presentation intervals. Because sums of per-pass percentiles are not whole-frame GPU percentiles and end-to-end presentation frame intervals are not recorded here (see #267), whole-frame 60 fps compliance remains unconfirmed by these histograms alone.
- **Other telemetry notes:** One `main.loaf` of `379.33 ms` occurred during `great-noon-walk` startup, and `ui.update` p95 ranged `8.35–12.81 ms`.

## Full frame-time and per-pass GPU histograms

| Scene | Group | Metric | n | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Budget |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `great-noon-walk` | thread | `main.loaf` | 1 | 379.33 | 379.33 | 379.33 | 379.33 | — |
| `great-noon-walk` | thread | `render.frame` | 7395 | 0.84 | 0.99 | 1.82 | 4.04 | 3 ms (PASS) |
| `great-noon-walk` | thread | `sim.tick` | 3660 | 0.03 | 0.05 | 0.06 | 0.34 | — |
| `great-noon-walk` | thread | `ui.update` | 249 | 0.14 | 12.81 | 12.81 | 12.81 | — |
| `great-noon-walk` | pass | `gpu.atmosphere` | 1834 | 0.66 | 0.98 | 2.23 | 2.23 | 1 ms (PASS) |
| `great-noon-walk` | pass | `gpu.sky` | 1834 | 1.28 | 2.49 | 2.69 | 2.96 | 1.5 ms (OVER) |
| `great-noon-walk` | pass | `gpu.terrain` | 1834 | 2.52 | 4.18 | 4.65 | 4.79 | 4 ms (OVER) |
| `great-noon-walk` | pass | `gpu.tonemap` | 1848 | 0.71 | 0.95 | 2.27 | 2.33 | — |
| `great-noon-walk` | pass | `render.encode` | 7395 | 0.81 | 0.95 | 1.56 | 3.98 | — |
| `great-noon-walk` | pass | `render.read` | 7395 | 0.03 | 0.05 | 0.05 | 0.10 | — |
| `great-noon-walk` | pass | `render.submit` | 7395 | 0.03 | 0.05 | 0.05 | 0.38 | — |
| `great-noon-walk` | pass | `render.uniforms` | 7395 | 0.03 | 0.05 | 0.07 | 0.54 | — |
| `great-dusk-climb` | thread | `render.frame` | 3957 | 0.64 | 0.94 | 1.63 | 4.03 | 3 ms (PASS) |
| `great-dusk-climb` | thread | `sim.tick` | 1980 | 0.03 | 0.16 | 0.31 | 1.02 | — |
| `great-dusk-climb` | thread | `ui.update` | 133 | 0.19 | 8.35 | 8.35 | 8.35 | — |
| `great-dusk-climb` | pass | `gpu.atmosphere` | 988 | 0.90 | 2.20 | 2.30 | 2.70 | 1 ms (OVER) |
| `great-dusk-climb` | pass | `gpu.sky` | 988 | 1.53 | 2.76 | 2.79 | 2.91 | 1.5 ms (OVER) |
| `great-dusk-climb` | pass | `gpu.terrain` | 988 | 2.51 | 4.22 | 4.59 | 4.59 | 4 ms (OVER) |
| `great-dusk-climb` | pass | `gpu.tonemap` | 989 | 0.97 | 2.37 | 2.44 | 2.82 | — |
| `great-dusk-climb` | pass | `render.encode` | 3957 | 0.57 | 0.90 | 1.63 | 3.94 | — |
| `great-dusk-climb` | pass | `render.read` | 3957 | 0.03 | 0.05 | 0.05 | 0.10 | — |
| `great-dusk-climb` | pass | `render.submit` | 3957 | 0.03 | 0.05 | 0.06 | 0.09 | — |
| `great-dusk-climb` | pass | `render.uniforms` | 3957 | 0.03 | 0.05 | 0.07 | 0.42 | — |
| `orbital-sunset-pan` | thread | `render.frame` | 2638 | 0.79 | 0.94 | 1.34 | 4.16 | 3 ms (PASS) |
| `orbital-sunset-pan` | thread | `sim.tick` | 1320 | 0.03 | 0.05 | 0.06 | 15.90 | — |
| `orbital-sunset-pan` | thread | `ui.update` | 89 | 0.14 | 9.33 | 9.33 | 9.33 | — |
| `orbital-sunset-pan` | pass | `gpu.atmosphere` | 658 | 0.62 | 1.09 | 1.18 | 2.55 | 1 ms (OVER) |
| `orbital-sunset-pan` | pass | `gpu.sky` | 658 | 1.54 | 2.31 | 2.39 | 2.71 | 1.5 ms (OVER) |
| `orbital-sunset-pan` | pass | `gpu.terrain` | 658 | 2.54 | 3.91 | 4.18 | 4.18 | 4 ms (PASS) |
| `orbital-sunset-pan` | pass | `gpu.tonemap` | 659 | 0.69 | 1.22 | 1.28 | 2.66 | — |
| `orbital-sunset-pan` | pass | `render.encode` | 2638 | 0.76 | 0.92 | 1.29 | 4.09 | — |
| `orbital-sunset-pan` | pass | `render.read` | 2638 | 0.03 | 0.05 | 0.05 | 0.10 | — |
| `orbital-sunset-pan` | pass | `render.submit` | 2638 | 0.03 | 0.05 | 0.05 | 0.05 | — |
| `orbital-sunset-pan` | pass | `render.uniforms` | 2638 | 0.03 | 0.05 | 0.06 | 0.33 | — |
| `small-ring-arch` | thread | `render.frame` | 4077 | 0.70 | 1.07 | 1.69 | 4.11 | 3 ms (PASS) |
| `small-ring-arch` | thread | `sim.tick` | 1980 | 0.03 | 0.09 | 0.13 | 1.86 | — |
| `small-ring-arch` | thread | `ui.update` | 137 | 0.15 | 9.26 | 9.26 | 9.26 | — |
| `small-ring-arch` | pass | `gpu.atmosphere` | 1018 | 0.68 | 1.53 | 2.13 | 2.34 | 1 ms (OVER) |
| `small-ring-arch` | pass | `gpu.sky` | 1018 | 1.81 | 2.34 | 2.64 | 2.75 | 1.5 ms (OVER) |
| `small-ring-arch` | pass | `gpu.terrain` | 1018 | 1.13 | 3.84 | 4.28 | 4.49 | 4 ms (PASS) |
| `small-ring-arch` | pass | `gpu.tonemap` | 1019 | 0.79 | 1.62 | 2.30 | 2.47 | — |
| `small-ring-arch` | pass | `render.encode` | 4077 | 0.67 | 1.01 | 1.57 | 4.04 | — |
| `small-ring-arch` | pass | `render.read` | 4077 | 0.03 | 0.05 | 0.05 | 0.10 | — |
| `small-ring-arch` | pass | `render.submit` | 4077 | 0.03 | 0.04 | 0.04 | 0.04 | — |
| `small-ring-arch` | pass | `render.uniforms` | 4077 | 0.03 | 0.05 | 0.06 | 0.33 | — |

## Visual inspection notes (all 10 full-resolution screenshots)

- **`bishop-arch`**: Wide Bishop Ring arch sweeping straight overhead with distinct real worldgen overview continents/seas and symmetric glowing rim walls framing the sky.
- **`small-arch` & `tuned-arch`**: Crisp ring arches rising vertically into the blue sky with real overview detail (`small-arch` shows both curved rim walls; `tuned-arch` rises cleanly behind a foreground ridge).
- **`great-arch` & `orbital-arch`**: Thin distant arches rising straight up center-frame (`great-arch` shows a shadow-square eclipse gap in the arch above a rocky ridge with green patches; `orbital-arch` shows a clean thin arch in clear blue morning sky).
- **`great-ground` & `tuned-ground`**: At the default `/r/amber-hollow?t=0.4&look=20,-5` spawn, the camera stands immediately in front of a steep rocky slope (filling most of `great-ground` and the left half of `tuned-ground`, with green hills and water visible on the right of `tuned-ground`).
- **`orbital-ground`**: Wide pale sandy/bright plain with green hills along the horizon and a faint vertical arch line rising in the sky.
- **`small-ground` & `bishop-ground`**: Default `/r/amber-hollow` spawns over undulating blue water-material terrain (unflattened M1 water terrain) stretching into atmospheric haze, with distant peaks on the far left of `small-ground` and a faint arch overhead.
- **HUD discrepancy (`#275`)**: Build `9202f40` enables `ui-onboarding-and-privacy` by default (`apps/web/src/skeleton/wire.ts:24–29`), which normally suppresses the skeleton HUD (`wire.ts:69–75`). However, during `benchShot=1` captures, `apps/web/src/bench/entry.ts:71–75` injects `no-ui-onboarding-and-privacy` to keep the `@arcward/ui` overlay out of reference views — inadvertently re-enabling the walking-skeleton top hint and `#skeleton-status` bottom-left pill (`Walking · ... · F flies`) across all 10 screenshots. Reported as a capture/configuration discrepancy (tracked in #275) rather than expected clean-view output.

## Full-resolution screenshots

### great-ground — great preset, standing on the ground in the morning

![great-ground](screenshots/great-ground.png)

### great-arch — great preset, looking up at the arch (real overview map)

![great-arch](screenshots/great-arch.png)

### orbital-ground — orbital preset, standing on the ground in the morning

![orbital-ground](screenshots/orbital-ground.png)

### orbital-arch — orbital preset, looking up at the arch (real overview map)

![orbital-arch](screenshots/orbital-arch.png)

### small-ground — small preset, standing on the ground in the morning

![small-ground](screenshots/small-ground.png)

### small-arch — small preset, looking up at the arch (real overview map)

![small-arch](screenshots/small-arch.png)

### tuned-ground — tuned preset, standing on the ground in the morning

![tuned-ground](screenshots/tuned-ground.png)

### tuned-arch — tuned preset, looking up at the arch (real overview map)

![tuned-arch](screenshots/tuned-arch.png)

### bishop-ground — bishop preset, standing on the ground in the morning

![bishop-ground](screenshots/bishop-ground.png)

### bishop-arch — bishop preset, looking up at the arch (real overview map)

![bishop-arch](screenshots/bishop-arch.png)
