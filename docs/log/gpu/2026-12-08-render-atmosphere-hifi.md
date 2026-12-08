# 2026-12-08: real GPU check — `render-atmosphere-hifi`

- **Commit:** `7b23d151b14a`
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

### HERO tier (1920x1080, 6s pan, budget <= 1.10 ms)

- **Measured:** 39.8 fps · `atmosphere-hifi` + `atmo-hifi-apply` p50 = **1.526 ms**, p95 = **2.440 ms** (sum of the two passes) · budget on p95: **OVER**
- For scale, `gpu.tonemap` (a plain full-screen pass) in the same window: p50 = 1.559 ms, p95 = 2.431 ms
- `hifi-sky`: p50 = 1.269 ms, p95 = 2.148 ms · LUT rebuilds = 4, SkyView rebuilds = 16

| Histogram | count | p50 ms | p95 ms | p99 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| gpu.atmo-hifi-apply | 16 | 1.448 | 2.321 | 2.372 | 2.372 |
| gpu.atmosphere | 16 | 0.000 | 0.000 | 0.000 | 0.000 |
| gpu.atmosphere-hifi | 16 | 0.078 | 0.120 | 0.120 | 0.120 |
| gpu.hifi-sky | 16 | 1.269 | 2.148 | 2.149 | 2.149 |
| gpu.sky | 16 | 0.000 | 0.000 | 0.000 | 0.000 |
| gpu.terrain | 16 | 1.340 | 2.225 | 2.225 | 2.225 |
| gpu.tonemap | 16 | 1.559 | 2.431 | 2.496 | 2.496 |
| render.encode | 63 | 4.067 | 5.731 | 6.100 | 6.100 |
| render.frame | 63 | 4.098 | 5.731 | 6.100 | 6.100 |
| render.read | 63 | 0.029 | 0.096 | 0.099 | 0.100 |
| render.submit | 63 | 0.030 | 0.096 | 0.100 | 0.100 |
| render.uniforms | 63 | 0.030 | 0.097 | 0.100 | 0.100 |

### LAPTOP tier (1248x702, 6s pan, budget <= 0.90 ms)

- **Measured:** 41.5 fps · `atmosphere-hifi` + `atmo-hifi-apply` p50 = **0.814 ms**, p95 = **0.863 ms** (sum of the two passes) · budget on p95: **PASS**
- For scale, `gpu.tonemap` (a plain full-screen pass) in the same window: p50 = 0.814 ms, p95 = 0.842 ms
- `hifi-sky`: p50 = 0.668 ms, p95 = 0.699 ms · LUT rebuilds = 5, SkyView rebuilds = 17

| Histogram | count | p50 ms | p95 ms | p99 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| gpu.atmo-hifi-apply | 15 | 0.777 | 0.793 | 0.793 | 0.793 |
| gpu.atmosphere | 15 | 0.000 | 0.000 | 0.000 | 0.000 |
| gpu.atmosphere-hifi | 15 | 0.037 | 0.070 | 0.070 | 0.070 |
| gpu.hifi-sky | 15 | 0.668 | 0.699 | 0.699 | 0.699 |
| gpu.sky | 15 | 0.000 | 0.000 | 0.000 | 0.000 |
| gpu.terrain | 15 | 1.000 | 1.053 | 1.053 | 1.053 |
| gpu.tonemap | 15 | 0.814 | 0.842 | 0.842 | 0.842 |
| render.encode | 62 | 2.373 | 2.685 | 2.700 | 2.700 |
| render.frame | 62 | 2.445 | 2.720 | 2.800 | 2.800 |
| render.read | 62 | 0.028 | 0.054 | 0.099 | 0.100 |
| render.submit | 62 | 0.030 | 0.097 | 0.100 | 0.100 |
| render.uniforms | 62 | 0.034 | 0.098 | 0.100 | 0.100 |

### Budget result (scored on p95, as `tools/bench/src/compare.ts` does)

- `hero`: **OVER** (p95 2.440 ms against 1.10 ms; p50 1.526 ms)
- `laptop`: **PASS** (p95 0.863 ms against 0.90 ms; p50 0.814 ms)
- OVER is reported here and does not change the exit status; missing GPU timestamps or page errors do.

### M1 baseline reference (`1920x1080`, 3.5s pan on same hardware)

- `gpu.atmosphere`: p50=1.441ms / p95=2.280ms · `gpu.sky`: p50=1.221ms · `gpu.tonemap`: p50=1.557ms

### Continuous sun-sweep LUT rebuild telemetry (`hero`, 4s)

- SkyView+SkyLight rebuilds in 4s sweep: 240 · `gpu.atmosphere-hifi` p50=0.240ms / p95=0.252ms · `gpu.atmo-hifi-apply` p50=1.460ms

- Errors reported: none
