# 2026-12-08: real GPU check — `light-artificial`

- **Commit:** `4256898303db`
- **Adapter:** apple · metal-3
- **GPU timestamp queries:** supported
- **Platform:** `darwin-arm64` · **Chrome:** `159.0.8154.6`

## Task checklist ("Needs a real GPU")

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check light-artificial` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Full-resolution screenshots of the axis line and the track sun at day, dusk and night on the small and tuned presets; sky pass GPU time with artificial light on.

## Frame-time and per-pass GPU histograms

| Scene | Group | Metric | n | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Budget |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `light-artificial-sky-pan` | thread | `render.frame` | 1197 | 0.06 | 0.37 | 0.45 | 2.12 | — |
| `light-artificial-sky-pan` | thread | `sim.tick` | 660 | 0.05 | 0.28 | 0.53 | 0.74 | — |
| `light-artificial-sky-pan` | pass | `gpu.sky` | 299 | 2.16 | 2.37 | 3.14 | 3.76 | 1.5 ms (OVER) |
| `light-artificial-sky-pan` | pass | `gpu.tonemap` | 299 | 2.27 | 2.38 | 2.91 | 3.51 | — |
| `light-artificial-sky-pan` | pass | `render.encode` | 1197 | 0.04 | 0.20 | 0.26 | 1.51 | — |
| `light-artificial-sky-pan` | pass | `render.read` | 1197 | 0.03 | 0.05 | 0.05 | 0.10 | — |
| `light-artificial-sky-pan` | pass | `render.submit` | 1197 | 0.03 | 0.06 | 0.09 | 0.26 | — |
| `light-artificial-sky-pan` | pass | `render.uniforms` | 1197 | 0.03 | 0.08 | 0.09 | 0.47 | — |

## Full-resolution screenshots

### small-axis-line-day — Small ring, artificial axis-line at noon (t=0.5)

![small-axis-line-day](2026-12-08-light-artificial/small-axis-line-day.png)

### small-axis-line-dusk — Small ring, artificial axis-line at dusk (t=0.75)

![small-axis-line-dusk](2026-12-08-light-artificial/small-axis-line-dusk.png)

### small-axis-line-night — Small ring, artificial axis-line at midnight (t=0)

![small-axis-line-night](2026-12-08-light-artificial/small-axis-line-night.png)

### small-track-sun-day — Small ring, artificial track-sun near noon (t=0.54)

![small-track-sun-day](2026-12-08-light-artificial/small-track-sun-day.png)

### small-track-sun-dusk — Small ring, artificial track-sun at dusk (t=0.68)

![small-track-sun-dusk](2026-12-08-light-artificial/small-track-sun-dusk.png)

### small-track-sun-night — Small ring, artificial track-sun at midnight (t=0)

![small-track-sun-night](2026-12-08-light-artificial/small-track-sun-night.png)

### tuned-axis-line-day — Tuned ring, artificial axis-line at noon (t=0.5)

![tuned-axis-line-day](2026-12-08-light-artificial/tuned-axis-line-day.png)

### tuned-axis-line-dusk — Tuned ring, artificial axis-line at dusk (t=0.75)

![tuned-axis-line-dusk](2026-12-08-light-artificial/tuned-axis-line-dusk.png)

### tuned-axis-line-night — Tuned ring, artificial axis-line at midnight (t=0)

![tuned-axis-line-night](2026-12-08-light-artificial/tuned-axis-line-night.png)

### tuned-track-sun-day — Tuned ring, artificial track-sun near noon (t=0.54)

![tuned-track-sun-day](2026-12-08-light-artificial/tuned-track-sun-day.png)

### tuned-track-sun-dusk — Tuned ring, artificial track-sun at dusk (t=0.68)

![tuned-track-sun-dusk](2026-12-08-light-artificial/tuned-track-sun-dusk.png)

### tuned-track-sun-night — Tuned ring, artificial track-sun at midnight (t=0)

![tuned-track-sun-night](2026-12-08-light-artificial/tuned-track-sun-night.png)
