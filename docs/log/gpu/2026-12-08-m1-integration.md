# 2026-12-08: real GPU check — `m1-integration`

- **Commit:** `34da19050a70`
- **Adapter:** apple · metal-3
- **GPU timestamp queries:** supported
- **Platform:** `darwin-arm64` · **Chrome:** `159.0.8154.6`
- **JSON summary:** `2026-12-08-m1-integration.json`

## Task checklist ("Needs a real GPU")

The agent's own checks are the tests and low-resolution software-rendered screenshots;
numbers from software rendering are never reported as performance. The items below run
with `pnpm bench --gpu-check m1-integration` on Paul's computer, results committed to the
pull request, which carries the `needs-gpu-check` label until then (decision
`2026-12-08-rr4-real-gpu-checks`):

- All four benchmark scenes (`great-noon-walk`, `great-dusk-climb`, `orbital-sunset-pan`,
  `small-ring-arch`) on the real game page with every M1 feature on by default: frame
  time against the 60 fps budget (plan section 13).
- Full-resolution screenshots of each preset, ground view and arch view.

## Frame-time and per-pass GPU histograms

| Scene | Group | Metric | n | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Budget |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `great-noon-walk` | thread | `render.frame` | 3579 | 0.98 | 1.63 | 2.59 | 5.66 | 3 ms (PASS) |
| `great-noon-walk` | thread | `render.interval` | 3578 | 17.22 | 17.84 | 33.34 | 33.34 | 18 ms (PASS) |
| `great-noon-walk` | thread | `sim.tick` | 3659 | 0.03 | 0.24 | 0.60 | 27.41 | — |
| `great-noon-walk` | thread | `ui.update` | 131 | 0.08 | 0.65 | 0.65 | 0.65 | — |
| `great-noon-walk` | pass | `gpu.atmosphere` | 893 | 1.34 | 1.61 | 3.27 | 3.27 | 1 ms (OVER) |
| `great-noon-walk` | pass | `gpu.sky` | 893 | 1.21 | 1.42 | 3.33 | 3.33 | 1.5 ms (PASS) |
| `great-noon-walk` | pass | `gpu.terrain` | 893 | 1.95 | 2.44 | 3.88 | 3.88 | 4 ms (PASS) |
| `great-noon-walk` | pass | `gpu.tonemap` | 894 | 1.44 | 1.80 | 2.85 | 2.95 | — |
| `great-noon-walk` | pass | `render.encode` | 3579 | 0.92 | 1.57 | 2.40 | 5.61 | — |
| `great-noon-walk` | pass | `render.read` | 3579 | 0.02 | 0.05 | 0.05 | 0.12 | — |
| `great-noon-walk` | pass | `render.submit` | 3579 | 0.03 | 0.05 | 0.05 | 0.07 | — |
| `great-noon-walk` | pass | `render.uniforms` | 3579 | 0.03 | 0.06 | 0.13 | 0.65 | — |
| `great-dusk-climb` | thread | `render.frame` | 2035 | 0.29 | 1.63 | 2.40 | 4.91 | 3 ms (PASS) |
| `great-dusk-climb` | thread | `render.interval` | 2034 | 16.67 | 17.83 | 17.89 | 33.33 | 18 ms (PASS) |
| `great-dusk-climb` | thread | `sim.tick` | 1920 | 0.03 | 0.19 | 0.30 | 20.46 | — |
| `great-dusk-climb` | thread | `ui.update` | 68 | 0.08 | 0.64 | 0.64 | 0.64 | — |
| `great-dusk-climb` | pass | `gpu.atmosphere` | 508 | 2.01 | 2.25 | 3.84 | 4.04 | 1 ms (OVER) |
| `great-dusk-climb` | pass | `gpu.sky` | 508 | 1.82 | 2.04 | 3.83 | 3.83 | 1.5 ms (OVER) |
| `great-dusk-climb` | pass | `gpu.terrain` | 508 | 2.00 | 3.00 | 3.04 | 3.04 | 4 ms (PASS) |
| `great-dusk-climb` | pass | `gpu.tonemap` | 508 | 2.13 | 2.35 | 4.14 | 4.14 | — |
| `great-dusk-climb` | pass | `render.encode` | 2035 | 0.25 | 1.51 | 2.40 | 4.86 | — |
| `great-dusk-climb` | pass | `render.read` | 2035 | 0.03 | 0.05 | 0.05 | 0.11 | — |
| `great-dusk-climb` | pass | `render.submit` | 2035 | 0.03 | 0.05 | 0.06 | 0.10 | — |
| `great-dusk-climb` | pass | `render.uniforms` | 2035 | 0.03 | 0.06 | 0.11 | 0.59 | — |
| `orbital-sunset-pan` | thread | `render.frame` | 1260 | 0.96 | 1.63 | 2.39 | 4.49 | 3 ms (PASS) |
| `orbital-sunset-pan` | thread | `render.interval` | 1259 | 16.67 | 17.83 | 17.89 | 33.34 | 18 ms (PASS) |
| `orbital-sunset-pan` | thread | `sim.tick` | 1260 | 0.03 | 0.13 | 0.25 | 1.33 | — |
| `orbital-sunset-pan` | thread | `ui.update` | 42 | 0.08 | 0.64 | 0.64 | 0.64 | — |
| `orbital-sunset-pan` | pass | `gpu.atmosphere` | 313 | 1.94 | 2.44 | 4.48 | 4.48 | 1 ms (OVER) |
| `orbital-sunset-pan` | pass | `gpu.sky` | 313 | 1.69 | 2.28 | 2.48 | 2.48 | 1.5 ms (OVER) |
| `orbital-sunset-pan` | pass | `gpu.terrain` | 313 | 2.44 | 2.78 | 3.32 | 3.32 | 4 ms (PASS) |
| `orbital-sunset-pan` | pass | `gpu.tonemap` | 314 | 2.05 | 2.54 | 2.70 | 2.70 | — |
| `orbital-sunset-pan` | pass | `render.encode` | 1260 | 0.91 | 1.59 | 2.21 | 4.41 | — |
| `orbital-sunset-pan` | pass | `render.read` | 1260 | 0.03 | 0.05 | 0.05 | 0.10 | — |
| `orbital-sunset-pan` | pass | `render.submit` | 1260 | 0.03 | 0.05 | 0.05 | 0.20 | — |
| `orbital-sunset-pan` | pass | `render.uniforms` | 1260 | 0.03 | 0.05 | 0.08 | 0.47 | — |
| `small-ring-arch` | thread | `render.frame` | 1914 | 0.23 | 2.31 | 4.45 | 5.71 | 3 ms (PASS) |
| `small-ring-arch` | thread | `render.interval` | 1913 | 16.67 | 17.84 | 33.26 | 33.34 | 18 ms (PASS) |
| `small-ring-arch` | thread | `sim.tick` | 1980 | 0.03 | 0.29 | 0.62 | 35.26 | — |
| `small-ring-arch` | thread | `ui.update` | 66 | 0.09 | 0.68 | 0.68 | 0.68 | — |
| `small-ring-arch` | pass | `gpu.atmosphere` | 477 | 1.34 | 1.68 | 2.23 | 2.24 | 1 ms (OVER) |
| `small-ring-arch` | pass | `gpu.sky` | 477 | 1.24 | 1.54 | 2.07 | 2.11 | 1.5 ms (OVER) |
| `small-ring-arch` | pass | `gpu.terrain` | 477 | 0.11 | 1.95 | 2.09 | 2.21 | 4 ms (PASS) |
| `small-ring-arch` | pass | `gpu.tonemap` | 478 | 1.46 | 1.79 | 2.23 | 2.36 | — |
| `small-ring-arch` | pass | `render.encode` | 1914 | 0.18 | 2.17 | 4.12 | 5.66 | — |
| `small-ring-arch` | pass | `render.read` | 1914 | 0.03 | 0.05 | 0.05 | 0.12 | — |
| `small-ring-arch` | pass | `render.submit` | 1914 | 0.03 | 0.05 | 0.08 | 0.10 | — |
| `small-ring-arch` | pass | `render.uniforms` | 1914 | 0.03 | 0.06 | 0.11 | 0.48 | — |

## Full-resolution screenshots

### great-ground — great preset, standing on the ground in the morning

![great-ground](2026-12-08-m1-integration/great-ground.png)

### great-arch — great preset, looking up at the arch (real overview map)

![great-arch](2026-12-08-m1-integration/great-arch.png)

### orbital-ground — orbital preset, standing on the ground in the morning

![orbital-ground](2026-12-08-m1-integration/orbital-ground.png)

### orbital-arch — orbital preset, looking up at the arch (real overview map)

![orbital-arch](2026-12-08-m1-integration/orbital-arch.png)

### small-ground — small preset, standing on the ground in the morning

![small-ground](2026-12-08-m1-integration/small-ground.png)

### small-arch — small preset, looking up at the arch (real overview map)

![small-arch](2026-12-08-m1-integration/small-arch.png)

### tuned-ground — tuned preset, standing on the ground in the morning

![tuned-ground](2026-12-08-m1-integration/tuned-ground.png)

### tuned-arch — tuned preset, looking up at the arch (real overview map)

![tuned-arch](2026-12-08-m1-integration/tuned-arch.png)

### bishop-ground — bishop preset, standing on the ground in the morning

![bishop-ground](2026-12-08-m1-integration/bishop-ground.png)

### bishop-arch — bishop preset, looking up at the arch (real overview map)

![bishop-arch](2026-12-08-m1-integration/bishop-arch.png)
