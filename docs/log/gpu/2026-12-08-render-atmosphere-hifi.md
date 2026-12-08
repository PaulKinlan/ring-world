# 2026-12-08: real GPU check — `render-atmosphere-hifi`

- **Commit:** `1e7b03950571`
- **Adapter:** apple · metal-3
- **GPU timestamp queries:** supported
- **Platform:** `darwin-arm64` · **Chrome:** `159.0.8154.6`

## Task checklist ("Needs a real GPU")

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check render-atmosphere-hifi` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Atmosphere GPU time (laptop 0.9 ms with LUT rebuild amortised, hero 1.1 ms); the five reference views and a star-height sweep from noon to dusk, for Paul's eye.

- Browser: 159.0.8154.6
- Adapter: apple · metal-3
- Platform: darwin arm64
- Timestamps: true
- Viewport: 1920x1080 (hero 100% / laptop 65% = 1248x702)

### Reference & comparison captures (`1920x1080`, `hud=0`)

- `ref-01-first-light.png`
- `ref-02-into-the-star.png`
- `ref-03-high-day.png`
- `ref-04-long-dusk.png`
- `ref-05-arch.png`
- `compare-m1-orbital-lowsun.png`
- `compare-m15-orbital-lowsun.png`
- `compare-small-arch-1.0.png` & `compare-small-arch-2.5.png`

### Star-height sweep (`orbital`, `hero`, `h=600 m`)

| t | sun.z | skyLight.up RGB | skyLight.side RGB | sunAtCam RGB |
| ---: | ---: | --- | --- | --- |
| 0.500 | 0.9780 | (0.080, 0.163, 0.465) | (0.139, 0.183, 0.347) | (0.965, 0.803, 0.645) |
| 0.350 | 0.5749 | (0.070, 0.142, 0.395) | (0.107, 0.156, 0.298) | (0.942, 0.752, 0.541) |
| 0.280 | 0.1833 | (0.056, 0.105, 0.241) | (0.076, 0.118, 0.191) | (0.831, 0.534, 0.219) |
| 0.262 | 0.0737 | (0.046, 0.067, 0.119) | (0.059, 0.074, 0.087) | (0.630, 0.254, 0.031) |
| 0.254 | 0.0246 | (0.033, 0.037, 0.044) | (0.042, 0.039, 0.030) | (0.381, 0.087, 0.000) |
| 0.248 | -0.0123 | (0.015, 0.013, 0.016) | (0.018, 0.014, 0.011) | (0.000, 0.000, 0.000) |

### HERO tier (1920x1080, 6s pan)

- 39.0 fps · LUT rebuilds = 4, SkyView rebuilds = 16
- For scale, `gpu.tonemap` (a plain full-screen pass) in the same window: p50 = 1.576 ms, p95 = 1.674 ms

| Budget | p50 ms | p95 ms | Budget ms | On p95 |
| --- | ---: | ---: | ---: | --- |
| Prepare row: `gpu.atmosphere-hifi` (row shared with all order-20 compute) | 0.077 | 0.123 | 0.60 | **PASS** |
| Sky row: `gpu.hifi-sky` | 1.244 | 1.330 | 0.60 | **OVER** |
| Atmosphere row: `gpu.atmo-hifi-apply` | 1.459 | 1.563 | 0.50 | **OVER** |
| Task figure read as sky + atmosphere: `gpu.hifi-sky` + `gpu.atmo-hifi-apply` | 2.703 | 2.893 | 1.10 | **OVER** |
| Task figure read as prepare + atmosphere: `gpu.atmosphere-hifi` + `gpu.atmo-hifi-apply` | 1.535 | 1.686 | 1.10 | **OVER** |

| Histogram | count | p50 ms | p95 ms | p99 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| gpu.atmo-hifi-apply | 14 | 1.459 | 1.563 | 1.563 | 1.563 |
| gpu.atmosphere | 14 | 0.000 | 0.000 | 0.000 | 0.000 |
| gpu.atmosphere-hifi | 14 | 0.077 | 0.123 | 0.125 | 0.125 |
| gpu.hifi-sky | 14 | 1.244 | 1.330 | 1.330 | 1.330 |
| gpu.sky | 14 | 0.000 | 0.000 | 0.000 | 0.000 |
| gpu.terrain | 14 | 1.311 | 1.365 | 1.365 | 1.365 |
| gpu.tonemap | 14 | 1.576 | 1.674 | 1.674 | 1.674 |
| render.encode | 59 | 4.256 | 5.614 | 5.966 | 6.000 |
| render.frame | 59 | 4.339 | 5.833 | 6.100 | 6.100 |
| render.read | 59 | 0.030 | 0.096 | 0.099 | 0.100 |
| render.submit | 59 | 0.032 | 0.098 | 0.100 | 0.100 |
| render.uniforms | 59 | 0.034 | 0.098 | 0.100 | 0.100 |

### LAPTOP tier (1248x702, 6s pan)

- 42.3 fps · LUT rebuilds = 5, SkyView rebuilds = 17
- For scale, `gpu.tonemap` (a plain full-screen pass) in the same window: p50 = 0.838 ms, p95 = 0.872 ms

| Budget | p50 ms | p95 ms | Budget ms | On p95 |
| --- | ---: | ---: | ---: | --- |
| Prepare row: `gpu.atmosphere-hifi` (row shared with all order-20 compute) | 0.031 | 0.069 | 0.40 | **PASS** |
| Sky row: `gpu.hifi-sky` | 0.679 | 0.719 | 0.50 | **OVER** |
| Atmosphere row: `gpu.atmo-hifi-apply` | 0.784 | 0.823 | 0.40 | **OVER** |
| Task figure read as sky + atmosphere: `gpu.hifi-sky` + `gpu.atmo-hifi-apply` | 1.462 | 1.542 | 0.90 | **OVER** |
| Task figure read as prepare + atmosphere: `gpu.atmosphere-hifi` + `gpu.atmo-hifi-apply` | 0.814 | 0.892 | 0.90 | **PASS** |

| Histogram | count | p50 ms | p95 ms | p99 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| gpu.atmo-hifi-apply | 17 | 0.784 | 0.823 | 0.823 | 0.823 |
| gpu.atmosphere | 17 | 0.000 | 0.000 | 0.000 | 0.000 |
| gpu.atmosphere-hifi | 17 | 0.031 | 0.069 | 0.069 | 0.069 |
| gpu.hifi-sky | 17 | 0.679 | 0.719 | 0.719 | 0.719 |
| gpu.sky | 17 | 0.000 | 0.000 | 0.000 | 0.000 |
| gpu.terrain | 17 | 1.026 | 1.071 | 1.071 | 1.071 |
| gpu.tonemap | 17 | 0.838 | 0.872 | 0.872 | 0.872 |
| render.encode | 65 | 2.160 | 2.579 | 2.800 | 2.800 |
| render.frame | 65 | 2.212 | 2.662 | 2.900 | 2.900 |
| render.read | 65 | 0.028 | 0.054 | 0.099 | 0.100 |
| render.submit | 65 | 0.032 | 0.098 | 0.100 | 0.100 |
| render.uniforms | 65 | 0.035 | 0.099 | 0.100 | 0.100 |

### Budget result (scored on p95, as `tools/bench/src/compare.ts` does)

- `hero`, Prepare row: `gpu.atmosphere-hifi` (row shared with all order-20 compute): **PASS** (p95 0.123 ms against 0.60 ms; p50 0.077 ms)
- `hero`, Sky row: `gpu.hifi-sky`: **OVER** (p95 1.330 ms against 0.60 ms; p50 1.244 ms)
- `hero`, Atmosphere row: `gpu.atmo-hifi-apply`: **OVER** (p95 1.563 ms against 0.50 ms; p50 1.459 ms)
- `hero`, Task figure read as sky + atmosphere: `gpu.hifi-sky` + `gpu.atmo-hifi-apply`: **OVER** (p95 2.893 ms against 1.10 ms; p50 2.703 ms)
- `hero`, Task figure read as prepare + atmosphere: `gpu.atmosphere-hifi` + `gpu.atmo-hifi-apply`: **OVER** (p95 1.686 ms against 1.10 ms; p50 1.535 ms)
- `laptop`, Prepare row: `gpu.atmosphere-hifi` (row shared with all order-20 compute): **PASS** (p95 0.069 ms against 0.40 ms; p50 0.031 ms)
- `laptop`, Sky row: `gpu.hifi-sky`: **OVER** (p95 0.719 ms against 0.50 ms; p50 0.679 ms)
- `laptop`, Atmosphere row: `gpu.atmo-hifi-apply`: **OVER** (p95 0.823 ms against 0.40 ms; p50 0.784 ms)
- `laptop`, Task figure read as sky + atmosphere: `gpu.hifi-sky` + `gpu.atmo-hifi-apply`: **OVER** (p95 1.542 ms against 0.90 ms; p50 1.462 ms)
- `laptop`, Task figure read as prepare + atmosphere: `gpu.atmosphere-hifi` + `gpu.atmo-hifi-apply`: **PASS** (p95 0.892 ms against 0.90 ms; p50 0.814 ms)
- Summed rows add the percentiles of the passes, so their p95 is an upper bound on the p95 of the sum.
- The hero tier is budgeted for 1440p output at 0.75 to 1.0 internal scale (`QUALITY_TIERS` in `@arcward/core`); 1920x1080 is its smallest internal size. 2560x1440 was not measured.
- OVER is reported here and does not change the exit status; missing GPU timestamps or page errors do.

### M1 baseline reference (`1920x1080`, 3.5s pan on same hardware)

- `gpu.atmosphere`: p50=1.427ms / p95=1.469ms · `gpu.sky`: p50=1.168ms · `gpu.tonemap`: p50=1.534ms

### Continuous sun-sweep LUT rebuild telemetry (`hero`, 4s)

- SkyView+SkyLight rebuilds in 4s sweep: 240 · `gpu.atmosphere-hifi` p50=0.233ms / p95=0.251ms · `gpu.atmo-hifi-apply` p50=1.539ms

- Errors reported: none
