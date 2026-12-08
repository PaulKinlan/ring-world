# 2026-12-08: real GPU check — `sky-living-artefact-signals`

- **Commit:** `deefb9f29f5f`
- **Adapter:** apple · metal-3
- **GPU timestamp queries:** supported
- **Platform:** `darwin-arm64` · **Chrome:** `159.0.8154.6`
- **JSON summary:** `2026-12-08-sky-living-artefact-signals.json`

## Task checklist ("Needs a real GPU")

Run `pnpm bench --gpu-check sky-living-artefact-signals` (and `pnpm bench --flash-check`) on Paul's Mac (`apple · metal-3`) and commit measurements to `docs/log/gpu/` before removing `needs-gpu-check`:

- Pass GPU cost `<= 0.15 ms` p95 on laptop tier (`1920x1080`) and `<= 0.20 ms` p95 on hero tier (`2560x1440`) with `0` console, page, and WebGPU validation errors.
- WCAG 2.2 SC 2.3.1 `--flash-check` (`<= 3 Hz` flash rate) passes across failing and wrecked `great` (squares) and `small` (artificial) seeds.
- Visual inspection of `great` and `small` failing/wrecked captures confirms station-keeping plate pulses, rim breach plumes, arch beacons, and dead-segment discharge wisps behind `?flags=sky-living-artefact-signals`.

## Frame-time and per-pass GPU histograms

| Scene | Group | Metric | n | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Budget |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `living-artefact-failing-great-laptop` | thread | `render.frame` | 299 | 0.35 | 1.92 | 3.53 | 5.59 | — |
| `living-artefact-failing-great-laptop` | thread | `render.interval` | 298 | 17.22 | 17.83 | 17.89 | 33.33 | — |
| `living-artefact-failing-great-laptop` | thread | `sim.tick` | 300 | 0.05 | 0.23 | 0.40 | 20.09 | — |
| `living-artefact-failing-great-laptop` | thread | `ui.update` | 11 | 0.11 | 1.00 | 1.00 | 1.00 | — |
| `living-artefact-failing-great-laptop` | pass | `gpu.atmosphere` | 73 | 1.22 | 1.28 | 2.44 | 2.51 | — |
| `living-artefact-failing-great-laptop` | pass | `gpu.sky` | 73 | 1.13 | 1.19 | 2.41 | 2.41 | — |
| `living-artefact-failing-great-laptop` | pass | `gpu.sky-living-artefact` | 73 | 0.00 | 0.00 | 0.00 | 0.00 | 0.15 ms (PASS) |
| `living-artefact-failing-great-laptop` | pass | `gpu.terrain` | 73 | 0.09 | 0.60 | 1.29 | 1.29 | — |
| `living-artefact-failing-great-laptop` | pass | `gpu.tonemap` | 74 | 1.32 | 1.39 | 1.42 | 1.42 | — |
| `living-artefact-failing-great-laptop` | pass | `render.encode` | 299 | 0.28 | 1.90 | 3.53 | 5.47 | — |
| `living-artefact-failing-great-laptop` | pass | `render.read` | 299 | 0.03 | 0.05 | 0.05 | 0.10 | — |
| `living-artefact-failing-great-laptop` | pass | `render.submit` | 299 | 0.03 | 0.05 | 0.05 | 1.04 | — |
| `living-artefact-failing-great-laptop` | pass | `render.uniforms` | 299 | 0.03 | 0.06 | 0.12 | 0.64 | — |
| `living-artefact-wrecked-great-hero` | thread | `render.frame` | 299 | 0.54 | 3.34 | 6.55 | 7.19 | — |
| `living-artefact-wrecked-great-hero` | thread | `render.interval` | 298 | 17.22 | 17.83 | 17.89 | 33.34 | — |
| `living-artefact-wrecked-great-hero` | thread | `sim.tick` | 300 | 0.04 | 0.36 | 0.69 | 1.26 | — |
| `living-artefact-wrecked-great-hero` | thread | `ui.update` | 11 | 0.11 | 0.67 | 0.67 | 0.67 | — |
| `living-artefact-wrecked-great-hero` | pass | `gpu.atmosphere` | 73 | 1.57 | 1.74 | 2.26 | 2.30 | — |
| `living-artefact-wrecked-great-hero` | pass | `gpu.sky` | 73 | 1.45 | 1.58 | 1.64 | 1.64 | — |
| `living-artefact-wrecked-great-hero` | pass | `gpu.sky-living-artefact` | 73 | 0.00 | 0.00 | 0.00 | 0.00 | 0.15 ms (PASS) |
| `living-artefact-wrecked-great-hero` | pass | `gpu.terrain` | 73 | 1.15 | 1.74 | 1.92 | 1.92 | — |
| `living-artefact-wrecked-great-hero` | pass | `gpu.tonemap` | 74 | 1.69 | 1.88 | 2.81 | 2.81 | — |
| `living-artefact-wrecked-great-hero` | pass | `render.encode` | 299 | 0.47 | 3.26 | 6.55 | 7.11 | — |
| `living-artefact-wrecked-great-hero` | pass | `render.read` | 299 | 0.03 | 0.05 | 0.05 | 0.11 | — |
| `living-artefact-wrecked-great-hero` | pass | `render.submit` | 299 | 0.03 | 0.05 | 0.05 | 0.05 | — |
| `living-artefact-wrecked-great-hero` | pass | `render.uniforms` | 299 | 0.03 | 0.06 | 0.12 | 0.66 | — |
| `living-artefact-wrecked-small-artificial` | thread | `render.frame` | 300 | 0.92 | 3.16 | 6.30 | 7.12 | — |
| `living-artefact-wrecked-small-artificial` | thread | `render.interval` | 299 | 17.22 | 17.83 | 17.89 | 33.33 | — |
| `living-artefact-wrecked-small-artificial` | thread | `sim.tick` | 300 | 0.04 | 0.17 | 0.40 | 14.10 | — |
| `living-artefact-wrecked-small-artificial` | thread | `ui.update` | 11 | 0.11 | 0.70 | 0.70 | 0.70 | — |
| `living-artefact-wrecked-small-artificial` | pass | `gpu.atmo-hifi-apply` | 73 | 1.61 | 2.11 | 2.85 | 2.96 | — |
| `living-artefact-wrecked-small-artificial` | pass | `gpu.atmosphere-hifi` | 73 | 0.10 | 0.22 | 1.40 | 1.40 | — |
| `living-artefact-wrecked-small-artificial` | pass | `gpu.hifi-sky` | 73 | 1.35 | 1.50 | 2.64 | 2.65 | — |
| `living-artefact-wrecked-small-artificial` | pass | `gpu.prepass` | 73 | 0.50 | 1.41 | 1.66 | 1.67 | — |
| `living-artefact-wrecked-small-artificial` | pass | `gpu.scene-copy` | 73 | 0.00 | 0.00 | 0.00 | 0.00 | — |
| `living-artefact-wrecked-small-artificial` | pass | `gpu.sky-living-artefact` | 73 | 0.00 | 0.00 | 0.00 | 0.00 | 0.15 ms (PASS) |
| `living-artefact-wrecked-small-artificial` | pass | `gpu.terrain` | 73 | 0.47 | 1.46 | 1.51 | 1.51 | — |
| `living-artefact-wrecked-small-artificial` | pass | `gpu.tonemap` | 74 | 1.73 | 2.27 | 3.06 | 3.06 | — |
| `living-artefact-wrecked-small-artificial` | pass | `render.encode` | 300 | 0.84 | 3.05 | 6.30 | 7.05 | — |
| `living-artefact-wrecked-small-artificial` | pass | `render.read` | 300 | 0.03 | 0.05 | 0.05 | 0.12 | — |
| `living-artefact-wrecked-small-artificial` | pass | `render.submit` | 300 | 0.03 | 0.05 | 0.05 | 0.05 | — |
| `living-artefact-wrecked-small-artificial` | pass | `render.uniforms` | 300 | 0.03 | 0.06 | 0.15 | 0.73 | — |

## Full-resolution screenshots

### great-failing-dusk — Great ring (amber-hollow, failing): twilight beacons, thrusters, and rim breach vents

![great-failing-dusk](2026-12-08-sky-living-artefact-signals/great-failing-dusk.png)

### great-wrecked-night — Great ring (silent-span, wrecked): station-keeping thrusters, vents, and arch beacons

![great-wrecked-night](2026-12-08-sky-living-artefact-signals/great-wrecked-night.png)

### small-wrecked-artificial — Small ring (dead-water, wrecked artificial): dead/dim rail fault discharge wisps and beacons

![small-wrecked-artificial](2026-12-08-sky-living-artefact-signals/small-wrecked-artificial.png)
