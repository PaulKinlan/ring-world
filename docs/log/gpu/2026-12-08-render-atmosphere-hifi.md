# 2026-12-08: real GPU check — `render-atmosphere-hifi`

- **Commit:** `16dd1c89922e`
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

- Adapter: `apple · metal-3` · 48 timed single-pass submits/cell after 40 warmup frames in a renderer-free page (50% sky / 50% reversed-Z terrain 400 m–35 km, `orbital`, `h = 600 m`).
- Each pass runs alone (1 pass per submit + `mapAsync` sync) with zero competing workbench rAF submits; sustained active P-state is verified against identical-attachment `null` passes.

| Tier (internal size) | Scene | `nullSky` p50/p95 | `nullApply` p50/p95 | `prepare` steady p50/p95 | `prepare` rebuild p50/p95 | `hifi-sky` p50/p95 | `apply` p50/p95 | `sky + apply` p50/p95 | `prep + apply` p50/p95 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `laptop` (1248x702) | `dusk` (`t=0.255`) | 0.027 / 0.029 | 0.028 / 0.029 | 0.015 / 0.017 | 0.064 / 0.068 | 0.135 / 0.141 | 0.069 / 0.125 | 0.204 / 0.266 | 0.084 / 0.142 |
| `laptop` (1248x702) | `noon` (`t=0.500`) | 0.041 / 0.042 | 0.042 / 0.063 | 0.022 / 0.038 | 0.085 / 0.153 | 0.120 / 0.215 | 0.069 / 0.123 | 0.189 / 0.337 | 0.090 / 0.161 |
| `laptop` (1248x702) | `night` (`t=0.000`) | 0.033 / 0.037 | 0.033 / 0.033 | 0.017 / 0.017 | 0.063 / 0.068 | 0.131 / 0.137 | 0.052 / 0.056 | 0.184 / 0.193 | 0.070 / 0.073 |
| `hero-1080p` (1920x1080) | `dusk` (`t=0.255`) | 0.066 / 0.076 | 0.066 / 0.082 | 0.033 / 0.034 | 0.108 / 0.195 | 0.270 / 0.277 | 0.108 / 0.136 | 0.378 / 0.413 | 0.142 / 0.170 |
| `hero-1080p` (1920x1080) | `noon` (`t=0.500`) | 0.066 / 0.075 | 0.066 / 0.076 | 0.027 / 0.033 | 0.086 / 0.108 | 0.184 / 0.235 | 0.108 / 0.136 | 0.293 / 0.372 | 0.135 / 0.169 |
| `hero-1080p` (1920x1080) | `night` (`t=0.000`) | 0.056 / 0.058 | 0.055 / 0.057 | 0.022 / 0.023 | 0.070 / 0.074 | 0.207 / 0.214 | 0.082 / 0.090 | 0.290 / 0.303 | 0.105 / 0.113 |
| `hero-1440p` (2560x1440) | `dusk` (`t=0.255`) | 0.071 / 0.076 | 0.071 / 0.078 | 0.016 / 0.017 | 0.051 / 0.052 | 0.195 / 0.208 | 0.104 / 0.111 | 0.299 / 0.319 | 0.120 / 0.127 |
| `hero-1440p` (2560x1440) | `noon` (`t=0.500`) | 0.066 / 0.076 | 0.067 / 0.071 | 0.015 / 0.015 | 0.046 / 0.047 | 0.167 / 0.170 | 0.102 / 0.107 | 0.269 / 0.278 | 0.117 / 0.123 |
| `hero-1440p` (2560x1440) | `night` (`t=0.000`) | 0.065 / 0.067 | 0.068 / 0.085 | 0.015 / 0.015 | 0.046 / 0.047 | 0.246 / 0.253 | 0.105 / 0.114 | 0.350 / 0.367 | 0.119 / 0.129 |

### Budget result (scored on worst-case non-overlapped active-clock p95 across `dusk`, `noon`, `night`)

| Tier | Budget row | Worst scene | p50 ms | p95 ms | Budget ms | On p95 |
| --- | --- | --- | ---: | ---: | ---: | --- |
| laptop (1248x702, 0.65x of 1080p) | Prepare (`gpu.atmosphere-hifi` steady froxel) | `noon` | 0.022 | 0.038 | 0.40 | **PASS** |
| laptop (1248x702, 0.65x of 1080p) | Sky (`gpu.hifi-sky`) | `noon` | 0.120 | 0.215 | 0.50 | **PASS** |
| laptop (1248x702, 0.65x of 1080p) | Atmosphere (`gpu.atmo-hifi-apply`) | `dusk` | 0.069 | 0.125 | 0.40 | **PASS** |
| laptop (1248x702, 0.65x of 1080p) | Task (sky + atmosphere) | `noon` | 0.189 | 0.337 | 0.90 | **PASS** |
| laptop (1248x702, 0.65x of 1080p) | Task (prepare + atmosphere) | `noon` | 0.090 | 0.161 | 0.90 | **PASS** |
| hero 0.75x (1920x1080) | Prepare (`gpu.atmosphere-hifi` steady froxel) | `dusk` | 0.033 | 0.034 | 0.60 | **PASS** |
| hero 0.75x (1920x1080) | Sky (`gpu.hifi-sky`) | `dusk` | 0.270 | 0.277 | 0.60 | **PASS** |
| hero 0.75x (1920x1080) | Atmosphere (`gpu.atmo-hifi-apply`) | `noon` | 0.108 | 0.136 | 0.50 | **PASS** |
| hero 0.75x (1920x1080) | Task (sky + atmosphere) | `dusk` | 0.378 | 0.413 | 1.10 | **PASS** |
| hero 0.75x (1920x1080) | Task (prepare + atmosphere) | `dusk` | 0.142 | 0.170 | 1.10 | **PASS** |
| hero 1.00x native (2560x1440) | Prepare (`gpu.atmosphere-hifi` steady froxel) | `dusk` | 0.016 | 0.017 | 0.60 | **PASS** |
| hero 1.00x native (2560x1440) | Sky (`gpu.hifi-sky`) | `night` | 0.246 | 0.253 | 0.60 | **PASS** |
| hero 1.00x native (2560x1440) | Atmosphere (`gpu.atmo-hifi-apply`) | `night` | 0.105 | 0.114 | 0.50 | **PASS** |
| hero 1.00x native (2560x1440) | Task (sky + atmosphere) | `night` | 0.350 | 0.367 | 1.10 | **PASS** |
| hero 1.00x native (2560x1440) | Task (prepare + atmosphere) | `night` | 0.119 | 0.129 | 1.10 | **PASS** |

- `laptop`, Prepare (`gpu.atmosphere-hifi` steady froxel) (worst: `noon`): **PASS** (p95 0.038 ms against 0.40 ms; p50 0.022 ms)
- `laptop`, Sky (`gpu.hifi-sky`) (worst: `noon`): **PASS** (p95 0.215 ms against 0.50 ms; p50 0.120 ms)
- `laptop`, Atmosphere (`gpu.atmo-hifi-apply`) (worst: `dusk`): **PASS** (p95 0.125 ms against 0.40 ms; p50 0.069 ms)
- `laptop`, Task (sky + atmosphere) (worst: `noon`): **PASS** (p95 0.337 ms against 0.90 ms; p50 0.189 ms)
- `laptop`, Task (prepare + atmosphere) (worst: `noon`): **PASS** (p95 0.161 ms against 0.90 ms; p50 0.090 ms)
- `hero-1080p`, Prepare (`gpu.atmosphere-hifi` steady froxel) (worst: `dusk`): **PASS** (p95 0.034 ms against 0.60 ms; p50 0.033 ms)
- `hero-1080p`, Sky (`gpu.hifi-sky`) (worst: `dusk`): **PASS** (p95 0.277 ms against 0.60 ms; p50 0.270 ms)
- `hero-1080p`, Atmosphere (`gpu.atmo-hifi-apply`) (worst: `noon`): **PASS** (p95 0.136 ms against 0.50 ms; p50 0.108 ms)
- `hero-1080p`, Task (sky + atmosphere) (worst: `dusk`): **PASS** (p95 0.413 ms against 1.10 ms; p50 0.378 ms)
- `hero-1080p`, Task (prepare + atmosphere) (worst: `dusk`): **PASS** (p95 0.170 ms against 1.10 ms; p50 0.142 ms)
- `hero-1440p`, Prepare (`gpu.atmosphere-hifi` steady froxel) (worst: `dusk`): **PASS** (p95 0.017 ms against 0.60 ms; p50 0.016 ms)
- `hero-1440p`, Sky (`gpu.hifi-sky`) (worst: `night`): **PASS** (p95 0.253 ms against 0.60 ms; p50 0.246 ms)
- `hero-1440p`, Atmosphere (`gpu.atmo-hifi-apply`) (worst: `night`): **PASS** (p95 0.114 ms against 0.50 ms; p50 0.105 ms)
- `hero-1440p`, Task (sky + atmosphere) (worst: `night`): **PASS** (p95 0.367 ms against 1.10 ms; p50 0.350 ms)
- `hero-1440p`, Task (prepare + atmosphere) (worst: `night`): **PASS** (p95 0.129 ms against 1.10 ms; p50 0.119 ms)
- Every tier row is scored on the worst p95 across all three required scenes (`dusk`, `noon`, `night`), and summed rows add pass p95s as an upper bound.
- OVER is reported here and does not change the exit status; missing/invalid GPU timestamps, device validation errors, or page errors do.

### Multi-pass workbench pan — HERO tier (1920x1080, 6s pan, TBDR-overlapped context)

- 38.5 fps · LUT rebuilds = 4, SkyView rebuilds = 16
- For scale, `gpu.tonemap` (a plain full-screen pass) in the same window: p50 = 1.456 ms, p95 = 1.513 ms

| Budget | p50 ms | p95 ms | Budget ms | On p95 |
| --- | ---: | ---: | ---: | --- |
| Prepare row: `gpu.atmosphere-hifi` (row shared with all order-20 compute) | 0.079 | 0.125 | 0.60 | **PASS** |
| Sky row: `gpu.hifi-sky` | 1.148 | 1.198 | 0.60 | **OVER** |
| Atmosphere row: `gpu.atmo-hifi-apply` | 1.340 | 1.397 | 0.50 | **OVER** |
| Task figure read as sky + atmosphere: `gpu.hifi-sky` + `gpu.atmo-hifi-apply` | 2.488 | 2.595 | 1.10 | **OVER** |
| Task figure read as prepare + atmosphere: `gpu.atmosphere-hifi` + `gpu.atmo-hifi-apply` | 1.419 | 1.522 | 1.10 | **OVER** |

| Histogram | count | p50 ms | p95 ms | p99 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| gpu.atmo-hifi-apply | 15 | 1.340 | 1.397 | 1.397 | 1.397 |
| gpu.atmosphere | 15 | 0.000 | 0.000 | 0.000 | 0.000 |
| gpu.atmosphere-hifi | 15 | 0.079 | 0.125 | 0.126 | 0.126 |
| gpu.hifi-sky | 15 | 1.148 | 1.198 | 1.198 | 1.198 |
| gpu.sky | 15 | 0.000 | 0.000 | 0.000 | 0.000 |
| gpu.terrain | 15 | 1.340 | 1.413 | 1.413 | 1.413 |
| gpu.tonemap | 15 | 1.456 | 1.513 | 1.513 | 1.513 |
| render.encode | 57 | 4.208 | 5.732 | 5.991 | 6.000 |
| render.frame | 57 | 4.217 | 5.796 | 6.000 | 6.000 |
| render.read | 57 | 0.028 | 0.053 | 0.098 | 0.100 |
| render.submit | 57 | 0.029 | 0.093 | 0.099 | 0.100 |
| render.uniforms | 57 | 0.032 | 0.098 | 0.100 | 0.100 |

### Multi-pass workbench pan — LAPTOP tier (1248x702, 6s pan, TBDR-overlapped context)

- 41.3 fps · LUT rebuilds = 5, SkyView rebuilds = 17
- For scale, `gpu.tonemap` (a plain full-screen pass) in the same window: p50 = 0.768 ms, p95 = 0.814 ms

| Budget | p50 ms | p95 ms | Budget ms | On p95 |
| --- | ---: | ---: | ---: | --- |
| Prepare row: `gpu.atmosphere-hifi` (row shared with all order-20 compute) | 0.033 | 0.071 | 0.40 | **PASS** |
| Sky row: `gpu.hifi-sky` | 0.620 | 0.678 | 0.50 | **OVER** |
| Atmosphere row: `gpu.atmo-hifi-apply` | 0.721 | 0.768 | 0.40 | **OVER** |
| Task figure read as sky + atmosphere: `gpu.hifi-sky` + `gpu.atmo-hifi-apply` | 1.342 | 1.445 | 0.90 | **OVER** |
| Task figure read as prepare + atmosphere: `gpu.atmosphere-hifi` + `gpu.atmo-hifi-apply` | 0.755 | 0.838 | 0.90 | **PASS** |

| Histogram | count | p50 ms | p95 ms | p99 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| gpu.atmo-hifi-apply | 16 | 0.721 | 0.768 | 0.768 | 0.768 |
| gpu.atmosphere | 16 | 0.000 | 0.000 | 0.000 | 0.000 |
| gpu.atmosphere-hifi | 16 | 0.033 | 0.071 | 0.071 | 0.071 |
| gpu.hifi-sky | 16 | 0.620 | 0.678 | 0.678 | 0.678 |
| gpu.sky | 16 | 0.000 | 0.000 | 0.000 | 0.000 |
| gpu.terrain | 16 | 1.022 | 2.250 | 2.364 | 2.393 |
| gpu.tonemap | 16 | 0.768 | 0.814 | 0.814 | 0.814 |
| render.encode | 66 | 2.229 | 2.832 | 2.900 | 2.900 |
| render.frame | 66 | 2.333 | 2.832 | 2.981 | 3.000 |
| render.read | 66 | 0.028 | 0.054 | 0.099 | 0.100 |
| render.submit | 66 | 0.034 | 0.098 | 0.100 | 0.100 |
| render.uniforms | 66 | 0.036 | 0.099 | 0.100 | 0.100 |

### Multi-pass workbench raw overlapped notes (see active-clock budget result above)

- `hero`, Prepare row: `gpu.atmosphere-hifi` (row shared with all order-20 compute): **PASS** (raw overlapped p95 0.125 ms; p50 0.079 ms)
- `hero`, Sky row: `gpu.hifi-sky`: **OVER** (raw overlapped p95 1.198 ms; p50 1.148 ms)
- `hero`, Atmosphere row: `gpu.atmo-hifi-apply`: **OVER** (raw overlapped p95 1.397 ms; p50 1.340 ms)
- `hero`, Task figure read as sky + atmosphere: `gpu.hifi-sky` + `gpu.atmo-hifi-apply`: **OVER** (raw overlapped p95 2.595 ms; p50 2.488 ms)
- `hero`, Task figure read as prepare + atmosphere: `gpu.atmosphere-hifi` + `gpu.atmo-hifi-apply`: **OVER** (raw overlapped p95 1.522 ms; p50 1.419 ms)
- `laptop`, Prepare row: `gpu.atmosphere-hifi` (row shared with all order-20 compute): **PASS** (raw overlapped p95 0.071 ms; p50 0.033 ms)
- `laptop`, Sky row: `gpu.hifi-sky`: **OVER** (raw overlapped p95 0.678 ms; p50 0.620 ms)
- `laptop`, Atmosphere row: `gpu.atmo-hifi-apply`: **OVER** (raw overlapped p95 0.768 ms; p50 0.721 ms)
- `laptop`, Task figure read as sky + atmosphere: `gpu.hifi-sky` + `gpu.atmo-hifi-apply`: **OVER** (raw overlapped p95 1.445 ms; p50 1.342 ms)
- `laptop`, Task figure read as prepare + atmosphere: `gpu.atmosphere-hifi` + `gpu.atmo-hifi-apply`: **PASS** (raw overlapped p95 0.838 ms; p50 0.755 ms)
- Raw multi-pass workbench timestamps on macOS Metal 3 include ~3.7x idle-DVFS clock scaling and inter-pass TBDR tile overlap (compare `gpu.tonemap` in the same window); see the non-overlapped active-clock table above for true pass cost including native `2560x1440`.

### M1 baseline reference (`1920x1080`, 3.5s pan on same hardware)

- `gpu.atmosphere`: p50=1.411ms / p95=1.474ms · `gpu.sky`: p50=1.165ms · `gpu.tonemap`: p50=1.524ms

### Continuous sun-sweep LUT rebuild telemetry (`hero`, 4s)

- SkyView+SkyLight rebuilds in 4s sweep: 240 · `gpu.atmosphere-hifi` p50=0.244ms / p95=0.253ms · `gpu.atmo-hifi-apply` p50=1.254ms

- Errors reported: none
