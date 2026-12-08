# 2026-12-08: real GPU check — `render-atmosphere-hifi`

- **Commit:** `683b79f9ac80`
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
- Viewport: 1920x1080 workbench (hero 100% / laptop 65% = 1248x702) + isolated active-clock coverage at 1248x702, 1920x1080, and native 2560x1440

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

### Non-overlapped active-clock GPU benchmark (`laptop`, `hero 1080p`, `hero 1440p` native)

- Adapter: `apple · metal-3` · 48 timed single-pass submits/cell after 40 warmup frames (50% sky / 50% reversed-Z terrain 400 m–35 km, `orbital`, `h = 600 m`).
- Each pass runs alone in its own serialized burst so Metal 3 TBDR cannot overlap adjacent passes and sustained active P-state is verified against identical-attachment `null` passes.

| Tier (internal size) | Scene | `nullSky` p50/p95 | `nullApply` p50/p95 | `prepare` steady p50/p95 | `prepare` rebuild p50/p95 | `hifi-sky` p50/p95 | `apply` p50/p95 | `sky + apply` p50/p95 | `prep + apply` p50/p95 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `laptop` (1248x702) | `dusk` (`t=0.255`) | 0.027 / 0.030 | 0.029 / 0.034 | 0.015 / 0.019 | 0.064 / 0.079 | 0.112 / 0.333 | 0.069 / 0.121 | 0.181 / 0.454 | 0.084 / 0.141 |
| `laptop` (1248x702) | `noon` (`t=0.500`) | 0.041 / 0.082 | 0.042 / 0.043 | 0.022 / 0.038 | 0.085 / 0.194 | 0.117 / 0.127 | 0.055 / 0.070 | 0.172 / 0.197 | 0.077 / 0.108 |
| `laptop` (1248x702) | `night` (`t=0.000`) | 0.028 / 0.038 | 0.025 / 0.029 | 0.013 / 0.015 | 0.050 / 0.055 | 0.091 / 0.107 | 0.037 / 0.046 | 0.129 / 0.153 | 0.051 / 0.061 |
| `hero-1080p` (1920x1080) | `dusk` (`t=0.255`) | 0.045 / 0.051 | 0.045 / 0.050 | 0.019 / 0.021 | 0.066 / 0.083 | 0.163 / 0.176 | 0.082 / 0.102 | 0.245 / 0.278 | 0.101 / 0.122 |
| `hero-1080p` (1920x1080) | `noon` (`t=0.500`) | 0.045 / 0.071 | 0.043 / 0.064 | 0.018 / 0.020 | 0.056 / 0.066 | 0.126 / 0.141 | 0.074 / 0.094 | 0.199 / 0.235 | 0.092 / 0.114 |
| `hero-1080p` (1920x1080) | `night` (`t=0.000`) | 0.046 / 0.051 | 0.050 / 0.057 | 0.022 / 0.027 | 0.081 / 0.105 | 0.207 / 0.236 | 0.082 / 0.083 | 0.290 / 0.319 | 0.105 / 0.110 |
| `hero-1440p` (2560x1440) | `dusk` (`t=0.255`) | 0.071 / 0.232 | 0.068 / 0.110 | 0.015 / 0.016 | 0.046 / 0.049 | 0.198 / 0.207 | 0.102 / 0.104 | 0.300 / 0.311 | 0.117 / 0.120 |
| `hero-1440p` (2560x1440) | `noon` (`t=0.500`) | 0.065 / 0.066 | 0.067 / 0.070 | 0.015 / 0.016 | 0.048 / 0.052 | 0.169 / 0.176 | 0.105 / 0.147 | 0.273 / 0.323 | 0.120 / 0.163 |
| `hero-1440p` (2560x1440) | `night` (`t=0.000`) | 0.069 / 0.078 | 0.069 / 0.085 | 0.014 / 0.016 | 0.046 / 0.048 | 0.244 / 0.280 | 0.105 / 0.122 | 0.349 / 0.402 | 0.119 / 0.138 |

### Budget result (scored on non-overlapped active-clock p95, `dusk` pan pose)

| Tier | Budget row | p50 ms | p95 ms | Budget ms | On p95 |
| --- | --- | ---: | ---: | ---: | --- |
| laptop (1248x702, 0.65x of 1080p) | Prepare (`gpu.atmosphere-hifi` steady froxel) | 0.015 | 0.019 | 0.40 | **PASS** |
| laptop (1248x702, 0.65x of 1080p) | Sky (`gpu.hifi-sky`) | 0.112 | 0.333 | 0.50 | **PASS** |
| laptop (1248x702, 0.65x of 1080p) | Atmosphere (`gpu.atmo-hifi-apply`) | 0.069 | 0.121 | 0.40 | **PASS** |
| laptop (1248x702, 0.65x of 1080p) | Task (sky + atmosphere) | 0.181 | 0.454 | 0.90 | **PASS** |
| laptop (1248x702, 0.65x of 1080p) | Task (prepare + atmosphere) | 0.084 | 0.141 | 0.90 | **PASS** |
| hero 0.75x (1920x1080) | Prepare (`gpu.atmosphere-hifi` steady froxel) | 0.019 | 0.021 | 0.60 | **PASS** |
| hero 0.75x (1920x1080) | Sky (`gpu.hifi-sky`) | 0.163 | 0.176 | 0.60 | **PASS** |
| hero 0.75x (1920x1080) | Atmosphere (`gpu.atmo-hifi-apply`) | 0.082 | 0.102 | 0.50 | **PASS** |
| hero 0.75x (1920x1080) | Task (sky + atmosphere) | 0.245 | 0.278 | 1.10 | **PASS** |
| hero 0.75x (1920x1080) | Task (prepare + atmosphere) | 0.101 | 0.122 | 1.10 | **PASS** |
| hero 1.00x native (2560x1440) | Prepare (`gpu.atmosphere-hifi` steady froxel) | 0.015 | 0.016 | 0.60 | **PASS** |
| hero 1.00x native (2560x1440) | Sky (`gpu.hifi-sky`) | 0.198 | 0.207 | 0.60 | **PASS** |
| hero 1.00x native (2560x1440) | Atmosphere (`gpu.atmo-hifi-apply`) | 0.102 | 0.104 | 0.50 | **PASS** |
| hero 1.00x native (2560x1440) | Task (sky + atmosphere) | 0.300 | 0.311 | 1.10 | **PASS** |
| hero 1.00x native (2560x1440) | Task (prepare + atmosphere) | 0.117 | 0.120 | 1.10 | **PASS** |

- `laptop`, Prepare (`gpu.atmosphere-hifi` steady froxel): **PASS** (p95 0.019 ms against 0.40 ms; p50 0.015 ms)
- `laptop`, Sky (`gpu.hifi-sky`): **PASS** (p95 0.333 ms against 0.50 ms; p50 0.112 ms)
- `laptop`, Atmosphere (`gpu.atmo-hifi-apply`): **PASS** (p95 0.121 ms against 0.40 ms; p50 0.069 ms)
- `laptop`, Task (sky + atmosphere): **PASS** (p95 0.454 ms against 0.90 ms; p50 0.181 ms)
- `laptop`, Task (prepare + atmosphere): **PASS** (p95 0.141 ms against 0.90 ms; p50 0.084 ms)
- `hero-1080p`, Prepare (`gpu.atmosphere-hifi` steady froxel): **PASS** (p95 0.021 ms against 0.60 ms; p50 0.019 ms)
- `hero-1080p`, Sky (`gpu.hifi-sky`): **PASS** (p95 0.176 ms against 0.60 ms; p50 0.163 ms)
- `hero-1080p`, Atmosphere (`gpu.atmo-hifi-apply`): **PASS** (p95 0.102 ms against 0.50 ms; p50 0.082 ms)
- `hero-1080p`, Task (sky + atmosphere): **PASS** (p95 0.278 ms against 1.10 ms; p50 0.245 ms)
- `hero-1080p`, Task (prepare + atmosphere): **PASS** (p95 0.122 ms against 1.10 ms; p50 0.101 ms)
- `hero-1440p`, Prepare (`gpu.atmosphere-hifi` steady froxel): **PASS** (p95 0.016 ms against 0.60 ms; p50 0.015 ms)
- `hero-1440p`, Sky (`gpu.hifi-sky`): **PASS** (p95 0.207 ms against 0.60 ms; p50 0.198 ms)
- `hero-1440p`, Atmosphere (`gpu.atmo-hifi-apply`): **PASS** (p95 0.104 ms against 0.50 ms; p50 0.102 ms)
- `hero-1440p`, Task (sky + atmosphere): **PASS** (p95 0.311 ms against 1.10 ms; p50 0.300 ms)
- `hero-1440p`, Task (prepare + atmosphere): **PASS** (p95 0.120 ms against 1.10 ms; p50 0.117 ms)
- Summed rows add the percentiles of the passes, so their p95 is an upper bound on the p95 of the sum.
- OVER is reported here and does not change the exit status; missing GPU timestamps or page errors do.

### Multi-pass workbench pan — HERO tier (1920x1080, 6s pan, TBDR-overlapped context)

- 38.5 fps · LUT rebuilds = 4, SkyView rebuilds = 16
- For scale, `gpu.tonemap` (a plain full-screen pass) in the same window: p50 = 1.439 ms, p95 = 1.466 ms

| Budget | p50 ms | p95 ms | Budget ms | On p95 |
| --- | ---: | ---: | ---: | --- |
| Prepare row: `gpu.atmosphere-hifi` (row shared with all order-20 compute) | 0.081 | 0.127 | 0.60 | **PASS** |
| Sky row: `gpu.hifi-sky` | 1.141 | 1.167 | 0.60 | **OVER** |
| Atmosphere row: `gpu.atmo-hifi-apply` | 1.332 | 1.358 | 0.50 | **OVER** |
| Task figure read as sky + atmosphere: `gpu.hifi-sky` + `gpu.atmo-hifi-apply` | 2.473 | 2.525 | 1.10 | **OVER** |
| Task figure read as prepare + atmosphere: `gpu.atmosphere-hifi` + `gpu.atmo-hifi-apply` | 1.413 | 1.485 | 1.10 | **OVER** |

| Histogram | count | p50 ms | p95 ms | p99 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| gpu.atmo-hifi-apply | 15 | 1.332 | 1.358 | 1.358 | 1.358 |
| gpu.atmosphere | 15 | 0.000 | 0.000 | 0.000 | 0.000 |
| gpu.atmosphere-hifi | 15 | 0.081 | 0.127 | 0.127 | 0.127 |
| gpu.hifi-sky | 15 | 1.141 | 1.167 | 1.167 | 1.167 |
| gpu.sky | 15 | 0.000 | 0.000 | 0.000 | 0.000 |
| gpu.terrain | 15 | 1.306 | 1.366 | 1.366 | 1.366 |
| gpu.tonemap | 15 | 1.439 | 1.466 | 1.466 | 1.466 |
| render.encode | 57 | 4.368 | 5.915 | 6.100 | 6.100 |
| render.frame | 57 | 4.431 | 5.935 | 6.200 | 6.200 |
| render.read | 57 | 0.029 | 0.093 | 0.099 | 0.100 |
| render.submit | 57 | 0.031 | 0.098 | 0.100 | 0.100 |
| render.uniforms | 57 | 0.038 | 0.099 | 0.100 | 0.100 |

### Multi-pass workbench pan — LAPTOP tier (1248x702, 6s pan, TBDR-overlapped context)

- 41.5 fps · LUT rebuilds = 5, SkyView rebuilds = 17
- For scale, `gpu.tonemap` (a plain full-screen pass) in the same window: p50 = 0.792 ms, p95 = 0.835 ms

| Budget | p50 ms | p95 ms | Budget ms | On p95 |
| --- | ---: | ---: | ---: | --- |
| Prepare row: `gpu.atmosphere-hifi` (row shared with all order-20 compute) | 0.033 | 0.069 | 0.40 | **PASS** |
| Sky row: `gpu.hifi-sky` | 0.656 | 0.690 | 0.50 | **OVER** |
| Atmosphere row: `gpu.atmo-hifi-apply` | 0.738 | 0.778 | 0.40 | **OVER** |
| Task figure read as sky + atmosphere: `gpu.hifi-sky` + `gpu.atmo-hifi-apply` | 1.395 | 1.468 | 0.90 | **OVER** |
| Task figure read as prepare + atmosphere: `gpu.atmosphere-hifi` + `gpu.atmo-hifi-apply` | 0.772 | 0.848 | 0.90 | **PASS** |

| Histogram | count | p50 ms | p95 ms | p99 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| gpu.atmo-hifi-apply | 16 | 0.738 | 0.778 | 0.778 | 0.778 |
| gpu.atmosphere | 16 | 0.000 | 0.000 | 0.000 | 0.000 |
| gpu.atmosphere-hifi | 16 | 0.033 | 0.069 | 0.069 | 0.069 |
| gpu.hifi-sky | 16 | 0.656 | 0.690 | 0.690 | 0.690 |
| gpu.sky | 16 | 0.000 | 0.000 | 0.000 | 0.000 |
| gpu.terrain | 16 | 1.055 | 1.105 | 1.105 | 1.105 |
| gpu.tonemap | 16 | 0.792 | 0.835 | 0.835 | 0.835 |
| render.encode | 61 | 2.421 | 2.949 | 3.000 | 3.000 |
| render.frame | 61 | 2.446 | 2.989 | 3.100 | 3.100 |
| render.read | 61 | 0.028 | 0.053 | 0.098 | 0.100 |
| render.submit | 61 | 0.032 | 0.098 | 0.100 | 0.100 |
| render.uniforms | 61 | 0.033 | 0.098 | 0.100 | 0.100 |

### Multi-pass workbench raw overlapped notes (see active-clock budget result above)

- `hero`, Prepare row: `gpu.atmosphere-hifi` (row shared with all order-20 compute): **PASS** (raw overlapped p95 0.127 ms; p50 0.081 ms)
- `hero`, Sky row: `gpu.hifi-sky`: **OVER** (raw overlapped p95 1.167 ms; p50 1.141 ms)
- `hero`, Atmosphere row: `gpu.atmo-hifi-apply`: **OVER** (raw overlapped p95 1.358 ms; p50 1.332 ms)
- `hero`, Task figure read as sky + atmosphere: `gpu.hifi-sky` + `gpu.atmo-hifi-apply`: **OVER** (raw overlapped p95 2.525 ms; p50 2.473 ms)
- `hero`, Task figure read as prepare + atmosphere: `gpu.atmosphere-hifi` + `gpu.atmo-hifi-apply`: **OVER** (raw overlapped p95 1.485 ms; p50 1.413 ms)
- `laptop`, Prepare row: `gpu.atmosphere-hifi` (row shared with all order-20 compute): **PASS** (raw overlapped p95 0.069 ms; p50 0.033 ms)
- `laptop`, Sky row: `gpu.hifi-sky`: **OVER** (raw overlapped p95 0.690 ms; p50 0.656 ms)
- `laptop`, Atmosphere row: `gpu.atmo-hifi-apply`: **OVER** (raw overlapped p95 0.778 ms; p50 0.738 ms)
- `laptop`, Task figure read as sky + atmosphere: `gpu.hifi-sky` + `gpu.atmo-hifi-apply`: **OVER** (raw overlapped p95 1.468 ms; p50 1.395 ms)
- `laptop`, Task figure read as prepare + atmosphere: `gpu.atmosphere-hifi` + `gpu.atmo-hifi-apply`: **PASS** (raw overlapped p95 0.848 ms; p50 0.772 ms)
- Raw multi-pass workbench timestamps on macOS Metal 3 include ~3.7x idle-DVFS clock scaling and inter-pass TBDR tile overlap (compare `gpu.tonemap` in the same window); see the non-overlapped active-clock table above for true pass cost including native `2560x1440`.

### M1 baseline reference (`1920x1080`, 3.5s pan on same hardware)

- `gpu.atmosphere`: p50=1.434ms / p95=1.477ms · `gpu.sky`: p50=1.216ms · `gpu.tonemap`: p50=1.549ms

### Continuous sun-sweep LUT rebuild telemetry (`hero`, 4s)

- SkyView+SkyLight rebuilds in 4s sweep: 241 · `gpu.atmosphere-hifi` p50=0.245ms / p95=0.258ms · `gpu.atmo-hifi-apply` p50=1.312ms

- Errors reported: none
