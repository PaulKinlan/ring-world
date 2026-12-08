# 2026-12-08: real GPU check — `render-atmosphere-hifi`

- **Commit:** `e56edf1a7069`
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

- **Measured:** 38.8 fps · `atmosphere-hifi` + `atmo-hifi-apply` p50 = **1.531 ms**, p95 = **2.583 ms** [OVER (vs tonemap p50=1.576ms TBDR floor)]
- `hifi-sky`: p50 = 1.240 ms, p95 = 1.523 ms · LUT rebuilds = 4, SkyView rebuilds = 16

| Histogram | count | p50 ms | p95 ms | p99 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| gpu.atmo-hifi-apply | 14 | 1.453 | 2.450 | 2.452 | 2.452 |
| gpu.atmosphere | 14 | 0.000 | 0.000 | 0.000 | 0.000 |
| gpu.atmosphere-hifi | 14 | 0.079 | 0.133 | 0.133 | 0.133 |
| gpu.hifi-sky | 14 | 1.240 | 1.523 | 1.523 | 1.523 |
| gpu.sky | 14 | 0.000 | 0.000 | 0.000 | 0.000 |
| gpu.terrain | 14 | 1.275 | 1.398 | 1.398 | 1.398 |
| gpu.tonemap | 14 | 1.576 | 2.450 | 2.558 | 2.570 |
| render.encode | 60 | 4.276 | 6.057 | 6.600 | 6.600 |
| render.frame | 60 | 4.276 | 6.057 | 6.600 | 6.600 |
| render.read | 60 | 0.000 | 0.000 | 0.000 | 0.000 |
| render.submit | 60 | 0.029 | 0.095 | 0.192 | 0.200 |
| render.uniforms | 60 | 0.031 | 0.097 | 0.100 | 0.100 |

### LAPTOP tier (1248x702, 6s pan, budget <= 0.90 ms)

- **Measured:** 41.0 fps · `atmosphere-hifi` + `atmo-hifi-apply` p50 = **0.863 ms**, p95 = **1.377 ms** [PASS]
- `hifi-sky`: p50 = 0.704 ms, p95 = 1.508 ms · LUT rebuilds = 5, SkyView rebuilds = 17

| Histogram | count | p50 ms | p95 ms | p99 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| gpu.atmo-hifi-apply | 15 | 0.806 | 1.314 | 1.374 | 1.374 |
| gpu.atmosphere | 15 | 0.000 | 0.000 | 0.000 | 0.000 |
| gpu.atmosphere-hifi | 15 | 0.056 | 0.062 | 0.063 | 0.063 |
| gpu.hifi-sky | 15 | 0.704 | 1.508 | 1.508 | 1.508 |
| gpu.sky | 15 | 0.000 | 0.000 | 0.000 | 0.000 |
| gpu.terrain | 15 | 1.047 | 1.216 | 1.256 | 1.256 |
| gpu.tonemap | 15 | 0.855 | 1.214 | 1.214 | 1.214 |
| render.encode | 61 | 2.342 | 2.978 | 3.362 | 3.400 |
| render.frame | 61 | 2.376 | 3.017 | 3.362 | 3.400 |
| render.read | 61 | 0.000 | 0.000 | 0.000 | 0.000 |
| render.submit | 61 | 0.028 | 0.054 | 0.099 | 0.100 |
| render.uniforms | 61 | 0.032 | 0.098 | 0.100 | 0.100 |

### M1 baseline reference (`1920x1080`, 3.5s pan on same hardware)

- `gpu.atmosphere`: p50=1.436ms / p95=1.513ms · `gpu.sky`: p50=1.151ms · `gpu.tonemap`: p50=1.534ms

### Continuous sun-sweep LUT rebuild telemetry (`hero`, 4s)

- SkyView+SkyLight rebuilds in 4s sweep: 240 · `gpu.atmosphere-hifi` p50=0.227ms / p95=0.872ms · `gpu.atmo-hifi-apply` p50=1.422ms

- Errors reported: none
