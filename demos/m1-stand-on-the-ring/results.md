# M1 real-GPU check results (`m1-integration`)

- **Command:** `pnpm install --frozen-lockfile && pnpm bench --gpu-check m1-integration`
- **Commit:** `3003e593f219` (up-to-date `main` including PRs #285 open start views, #289/`#275` clean `benchShot=1` overlay, #283/`#277` `@arcward/ui` `ui.update`, and #281/`#276` sky + atmosphere optimization)
- **Date:** 2026-12-08
- **Adapter:** `apple · metal-3`
- **GPU timestamp queries:** supported (real per-pass timestamps via PR #248)
- **Platform:** `darwin-arm64` · **Chrome:** `159.0.8154.6` · **Resolution:** `1920x1080`

## Budget summary (evaluated at p95)

| Metric | Budget | `great-noon-walk` | `great-dusk-climb` | `orbital-sunset-pan` | `small-ring-arch` | Status |
| --- | ---: | --- | --- | --- | --- | --- |
| `render.frame` (CPU) | 3.0 ms | p50 `0.86` / p95 `1.02` (PASS) | p50 `0.48` / p95 `0.97` (PASS) | p50 `0.79` / p95 `0.94` (PASS) | p50 `0.79` / p95 `1.09` (PASS) | **PASS (4/4)** |
| `gpu.sky` | 1.5 ms | p50 `0.71` / p95 `0.81` (PASS) | p50 `0.72` / p95 `1.27` (PASS) | p50 `0.74` / p95 `1.08` (PASS) | p50 `1.19` / p95 `1.28` (PASS) | **PASS (4/4)** |
| `gpu.terrain` | 4.0 ms | p50 `2.36` / p95 `3.84` (PASS) | p50 `2.19` / **p95 `4.08`** (OVER) | p50 `2.17` / p95 `3.66` (PASS) | p50 `1.02` / p95 `3.85` (PASS) | **OVER (1/4)** |
| `gpu.atmosphere` | 1.0 ms | p50 `0.85` / p95 `0.94` (PASS) | p50 `0.87` / **p95 `1.62`** (OVER) | p50 `0.86` / **p95 `1.22`** (OVER) | p50 `1.31` / **p95 `1.39`** (OVER) | **OVER (3/4)** |

### Failing budgets & observations (reported only; not fixed in this PR)

- **`gpu.sky` (budget 1.5 ms) — NOW PASS (4/4):** Improved from `2.31–2.76 ms` p95 down to **`0.81–1.28 ms` p95** after PR #281 (#276).
- **`gpu.terrain` (budget 4.0 ms) — OVER (1/4):** `great-dusk-climb` hit **p95 `4.08 ms`** (p50 `2.19 ms`), while `great-noon-walk` (`3.84 ms`), `orbital-sunset-pan` (`3.66 ms`), and `small-ring-arch` (`3.85 ms`) passed. (`#278` terrain optimization in PR #280 is in review/CI and had not merged at `3003e59`; `#284` Item 2 flat water surface is queued behind `#280`.)
- **`gpu.atmosphere` (budget 1.0 ms) — OVER (3/4):** `great-noon-walk` passed (`0.94 ms` p95), while `great-dusk-climb` (`1.62 ms`), `small-ring-arch` (`1.39 ms`), and `orbital-sunset-pan` (`1.22 ms`) exceeded `1.0 ms` at p95 (p50 `0.85–1.31 ms`).
- **`ui.update` & `main.loaf` — IMPROVED:** Zero `main.loaf` events occurred across all 4 scenes (previously 1 × `379.33 ms` in `great-noon-walk`), and `ui.update` p95 dropped from `8.35–12.81 ms` to **`0.71–3.08 ms`** (p50 `0.08–0.10 ms`; `orbital-sunset-pan` `0.71 ms` and `small-ring-arch` `0.77 ms` pass `< 1.0 ms`) following PR #283 (`Refs #277`).
- **Per-pass sums vs whole-frame 60 fps (#267):** Summing the separate per-pass percentiles (`gpu.sky` + `gpu.terrain` + `gpu.atmosphere` + `gpu.tonemap`) gives `4.68–4.94 ms` (sum of p50s) and `6.59–8.72 ms` (sum of p95s). These are sums of separate pass percentiles rather than whole-frame GPU percentiles, and `render.frame` measures render-worker CPU time only (`0.94–1.09 ms` p95), not presentation intervals. Because end-to-end presentation frame intervals are not recorded here (#267), whole-frame 60 fps compliance remains unconfirmed by these histograms alone.

## Full frame-time and per-pass GPU histograms

| Scene | Group | Metric | n | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Budget |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `great-noon-walk` | thread | `render.frame` | 7313 | 0.86 | 1.02 | 1.45 | 4.29 | 3 ms (PASS) |
| `great-noon-walk` | thread | `sim.tick` | 3840 | 0.03 | 0.09 | 0.14 | 1.22 | — |
| `great-noon-walk` | thread | `ui.update` | 256 | 0.08 | 3.08 | 3.08 | 3.08 | — |
| `great-noon-walk` | pass | `gpu.atmosphere` | 1827 | 0.85 | 0.94 | 1.53 | 1.54 | 1 ms (PASS) |
| `great-noon-walk` | pass | `gpu.sky` | 1827 | 0.71 | 0.81 | 1.30 | 1.32 | 1.5 ms (PASS) |
| `great-noon-walk` | pass | `gpu.terrain` | 1827 | 2.36 | 3.84 | 4.23 | 4.37 | 4 ms (PASS) |
| `great-noon-walk` | pass | `gpu.tonemap` | 1828 | 0.89 | 1.00 | 1.60 | 1.64 | — |
| `great-noon-walk` | pass | `render.encode` | 7313 | 0.83 | 0.98 | 1.43 | 4.20 | — |
| `great-noon-walk` | pass | `render.read` | 7313 | 0.03 | 0.05 | 0.05 | 0.10 | — |
| `great-noon-walk` | pass | `render.submit` | 7313 | 0.03 | 0.05 | 0.05 | 0.06 | — |
| `great-noon-walk` | pass | `render.uniforms` | 7313 | 0.03 | 0.05 | 0.06 | 0.47 | — |
| `great-dusk-climb` | thread | `render.frame` | 3957 | 0.48 | 0.97 | 1.69 | 4.05 | 3 ms (PASS) |
| `great-dusk-climb` | thread | `sim.tick` | 2040 | 0.03 | 0.22 | 0.35 | 1.32 | — |
| `great-dusk-climb` | thread | `ui.update` | 136 | 0.10 | 1.67 | 1.67 | 1.67 | — |
| `great-dusk-climb` | pass | `gpu.atmosphere` | 988 | 0.87 | 1.62 | 2.25 | 2.58 | 1 ms (OVER) |
| `great-dusk-climb` | pass | `gpu.sky` | 988 | 0.72 | 1.27 | 1.94 | 1.95 | 1.5 ms (PASS) |
| `great-dusk-climb` | pass | `gpu.terrain` | 988 | 2.19 | 4.08 | 4.23 | 4.23 | 4 ms (OVER) |
| `great-dusk-climb` | pass | `gpu.tonemap` | 989 | 0.94 | 1.75 | 2.61 | 2.68 | — |
| `great-dusk-climb` | pass | `render.encode` | 3957 | 0.42 | 0.91 | 1.63 | 3.97 | — |
| `great-dusk-climb` | pass | `render.read` | 3957 | 0.03 | 0.05 | 0.05 | 0.10 | — |
| `great-dusk-climb` | pass | `render.submit` | 3957 | 0.03 | 0.05 | 0.05 | 0.10 | — |
| `great-dusk-climb` | pass | `render.uniforms` | 3957 | 0.03 | 0.05 | 0.06 | 0.41 | — |
| `orbital-sunset-pan` | thread | `render.frame` | 2639 | 0.79 | 0.94 | 1.45 | 4.06 | 3 ms (PASS) |
| `orbital-sunset-pan` | thread | `sim.tick` | 1320 | 0.03 | 0.09 | 0.11 | 0.49 | — |
| `orbital-sunset-pan` | thread | `ui.update` | 89 | 0.08 | 0.71 | 0.71 | 0.71 | — |
| `orbital-sunset-pan` | pass | `gpu.atmosphere` | 658 | 0.86 | 1.22 | 1.52 | 1.57 | 1 ms (OVER) |
| `orbital-sunset-pan` | pass | `gpu.sky` | 658 | 0.74 | 1.08 | 1.34 | 1.35 | 1.5 ms (PASS) |
| `orbital-sunset-pan` | pass | `gpu.terrain` | 658 | 2.17 | 3.66 | 3.95 | 3.95 | 4 ms (PASS) |
| `orbital-sunset-pan` | pass | `gpu.tonemap` | 659 | 0.91 | 1.25 | 1.60 | 1.69 | — |
| `orbital-sunset-pan` | pass | `render.encode` | 2639 | 0.77 | 0.91 | 1.36 | 3.98 | — |
| `orbital-sunset-pan` | pass | `render.read` | 2639 | 0.03 | 0.05 | 0.05 | 0.09 | — |
| `orbital-sunset-pan` | pass | `render.submit` | 2639 | 0.03 | 0.05 | 0.05 | 0.05 | — |
| `orbital-sunset-pan` | pass | `render.uniforms` | 2639 | 0.03 | 0.05 | 0.07 | 0.33 | — |
| `small-ring-arch` | thread | `render.frame` | 3958 | 0.79 | 1.09 | 1.66 | 3.90 | 3 ms (PASS) |
| `small-ring-arch` | thread | `sim.tick` | 1920 | 0.03 | 0.09 | 0.16 | 0.41 | — |
| `small-ring-arch` | thread | `ui.update` | 132 | 0.08 | 0.77 | 0.77 | 0.77 | — |
| `small-ring-arch` | pass | `gpu.atmosphere` | 988 | 1.31 | 1.39 | 1.59 | 2.25 | 1 ms (OVER) |
| `small-ring-arch` | pass | `gpu.sky` | 988 | 1.19 | 1.28 | 1.45 | 1.53 | 1.5 ms (PASS) |
| `small-ring-arch` | pass | `gpu.terrain` | 988 | 1.02 | 3.85 | 4.39 | 4.45 | 4 ms (PASS) |
| `small-ring-arch` | pass | `gpu.tonemap` | 989 | 1.42 | 1.50 | 1.93 | 2.36 | — |
| `small-ring-arch` | pass | `render.encode` | 3958 | 0.75 | 1.02 | 1.54 | 3.83 | — |
| `small-ring-arch` | pass | `render.read` | 3958 | 0.03 | 0.05 | 0.05 | 0.09 | — |
| `small-ring-arch` | pass | `render.submit` | 3958 | 0.03 | 0.04 | 0.04 | 0.04 | — |
| `small-ring-arch` | pass | `render.uniforms` | 3958 | 0.03 | 0.05 | 0.06 | 0.32 | — |

## Visual inspection notes (all 10 full-resolution screenshots)

- **Clean views & open start views verified (#285, #289 / #275):** All 10 captures have zero walking-skeleton hint banner or `#skeleton-status` pill, and every ground shot opens onto open terrain, horizon, and rising arch (no foreground slope blocking the view).
- **`great-ground`:** Pale sandy plain stretching to a flat horizon with faint green distant shore and a crisp thin vertical arch segmented by shadow-square gaps rising center-frame.
- **`great-arch`:** Clear morning sky gradient with a crisp thin vertical arch segmented by shadow-square eclipse gaps.
- **`orbital-ground`:** Rolling green terrain to an open horizon with the thin pale arch rising straight overhead center-frame.
- **`orbital-arch`:** Clear blue sky with a sharp thin vertical arch rising straight up center-frame.
- **`small-ground`:** Rolling green hills with a pale sandy shoreline patch on the right, distant jagged grey/purple peaks along the right horizon, and the ring arch + symmetric rim walls rising into pale morning sky.
- **`small-arch`:** Narrow vertical ring arch flanked by clean symmetric curved rim walls against the blue sky.
- **`tuned-ground`:** Rolling green landscape with blue water patches along both left and right horizons and a wide faint arch rising into morning haze with a shadow-square darkening band near the top.
- **`tuned-arch`:** Clear blue sky with the tapered ring arch rising center-frame and a shadow-square darkening band near the top.
- **`bishop-ground`:** Pale sandy shoreline in the foreground giving way to undulating blue-teal seabed water (`#284` Item 2 flat water surface is in flight behind `#280`) and distant green hills along the horizon, with the wide translucent Bishop arch rising behind morning haze.
- **`bishop-arch`:** Wide Bishop Ring arch sweeping cleanly overhead showing real worldgen overview landmasses/seas framed by symmetric curved rim walls.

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
