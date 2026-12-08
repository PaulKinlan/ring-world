# M1 real-GPU check results (`m1-integration`)

- **Command:** `pnpm install --frozen-lockfile && pnpm bench --gpu-check m1-integration`
- **Commit:** `4378cf80beb8` (up-to-date `main` after PR #280 `#278`, PR #293/#294/#299 `#284` visual polish, and PR #298 `Refs #295`)
- **Date:** 2026-12-08
- **Adapter:** `apple · metal-3`
- **GPU timestamp queries:** supported (real per-pass timestamps via PR #248)
- **Platform:** `darwin-arm64` · **Chrome:** `159.0.8154.6` · **Resolution:** `1920x1080`

## Budget summary (evaluated at p95)

| Metric | Budget | `great-noon-walk` | `great-dusk-climb` | `orbital-sunset-pan` | `small-ring-arch` | Status |
| --- | ---: | --- | --- | --- | --- | --- |
| `render.frame` (CPU) | 3.0 ms | p50 `0.73` / p95 `1.39` (PASS) | p50 `0.31` / p95 `1.09` (PASS) | p50 `0.74` / p95 `1.15` (PASS) | p50 `1.32` / **p95 `3.48`** (OVER) | **OVER (1/4)** |
| `gpu.sky` | 1.5 ms | p50 `0.57` / p95 `1.02` (PASS) | p50 `1.14` / p95 `1.44` (PASS) | p50 `0.85` / **p95 `1.58`** (OVER) | p50 `0.88` / p95 `1.50` (PASS) | **OVER (1/4)** |
| `gpu.terrain` | 4.0 ms | p50 `1.17` / p95 `2.08` (PASS) | p50 `1.24` / p95 `2.66` (PASS) | p50 `1.51` / p95 `2.77` (PASS) | p50 `0.20` / p95 `1.95` (PASS) | **PASS (4/4)** |
| `gpu.atmosphere` | 1.0 ms | p50 `0.70` / **p95 `1.28`** (OVER) | p50 `1.43` / **p95 `1.68`** (OVER) | p50 `0.97` / **p95 `1.74`** (OVER) | p50 `0.95` / **p95 `1.64`** (OVER) | **OVER (4/4)** |

### Budget status & observations (reported only; not fixed in this PR)

- **`gpu.terrain` (budget 4.0 ms) — NOW PASS (4/4):** Dropped to **`1.95–2.77 ms` p95** (p50 `0.20–1.51 ms`) across all four scenes after PR #280 (`#278`) and PR #299 (`#284` Item 3).
- **`gpu.sky` (budget 1.5 ms) — OVER (1/4):** Passed on `great-noon-walk` (`1.02 ms`), `great-dusk-climb` (`1.44 ms`), and `small-ring-arch` (`1.50 ms`), while `orbital-sunset-pan` hit **p95 `1.58 ms`** (p50 `0.85 ms`, likely DVFS lower GPU clock on lighter post-`#280` frames; see `#295`).
- **`render.frame` (CPU only, budget 3.0 ms) — OVER (1/4):** Passed on `great-noon-walk` (`1.39 ms`), `great-dusk-climb` (`1.09 ms`), and `orbital-sunset-pan` (`1.15 ms`), while `small-ring-arch` hit **p95 `3.48 ms`** (p50 `1.32 ms`, max `15.57 ms`).
- **`gpu.atmosphere` (budget 1.0 ms) — OVER (4/4) at native 1080p (`#295`):** Measured **`1.28–1.74 ms` p95** (p50 `0.70–1.43 ms`) at `1920x1080`. As diagnosed in `#295` / PR #298, this is the native-1080p Metal 3 TBDR full-screen `rgba16float` load+store bandwidth floor combined with Apple Silicon DVFS clock scaling on lighter post-`#280` frames (already passes at `1280x720`: `0.64–0.75 ms` p95 in `#295`, tracking M1.5 `render-taa` `#157` internal resolution scaling & `#154`).
- **`ui.update` & `main.loaf`:** `ui.update` p95 was **`0.68–1.89 ms`** (p50 `0.09–0.12 ms`; `0.68–0.76 ms` on 3/4 scenes). Three scenes each saw one borderline `main.loaf` (`58.23 ms` on `great-noon-walk`, `50.74 ms` on `orbital-sunset-pan`, `50.85–51.09 ms` max on `small-ring-arch`).
- **Per-pass sums vs whole-frame 60 fps (#267):** Summing the separate per-pass percentiles (`gpu.sky` + `gpu.terrain` + `gpu.atmosphere` + `gpu.tonemap`) gives `3.05–5.36 ms` (sum of p50s) and `5.77–7.96 ms` (sum of p95s). These are sums of separate pass percentiles rather than whole-frame GPU percentiles, and `render.frame` measures render-worker CPU work only, not presentation intervals. Because end-to-end presentation frame intervals are not recorded here (#267), whole-frame 60 fps compliance remains unconfirmed by these histograms alone.

## Full frame-time and per-pass GPU histograms

| Scene | Group | Metric | n | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Budget |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `great-noon-walk` | thread | `main.loaf` | 1 | 58.23 | 58.23 | 58.23 | 58.23 | — |
| `great-noon-walk` | thread | `render.frame` | 7802 | 0.73 | 1.39 | 1.91 | 3.96 | 3 ms (PASS) |
| `great-noon-walk` | thread | `sim.tick` | 3600 | 0.03 | 0.05 | 0.09 | 0.39 | — |
| `great-noon-walk` | thread | `ui.update` | 262 | 0.11 | 1.89 | 1.90 | 1.90 | — |
| `great-noon-walk` | pass | `gpu.atmosphere` | 1949 | 0.70 | 1.28 | 1.78 | 2.99 | 1 ms (OVER) |
| `great-noon-walk` | pass | `gpu.sky` | 1949 | 0.57 | 1.02 | 1.65 | 2.24 | 1.5 ms (PASS) |
| `great-noon-walk` | pass | `gpu.terrain` | 1949 | 1.17 | 2.08 | 2.21 | 2.59 | 4 ms (PASS) |
| `great-noon-walk` | pass | `gpu.tonemap` | 1950 | 0.78 | 1.39 | 2.32 | 3.48 | — |
| `great-noon-walk` | pass | `render.encode` | 7802 | 0.70 | 1.29 | 1.76 | 3.88 | — |
| `great-noon-walk` | pass | `render.read` | 7802 | 0.03 | 0.05 | 0.05 | 0.09 | — |
| `great-noon-walk` | pass | `render.submit` | 7802 | 0.03 | 0.05 | 0.05 | 0.10 | — |
| `great-noon-walk` | pass | `render.uniforms` | 7802 | 0.03 | 0.05 | 0.07 | 0.42 | — |
| `great-dusk-climb` | thread | `render.frame` | 3985 | 0.31 | 1.09 | 1.85 | 10.13 | 3 ms (PASS) |
| `great-dusk-climb` | thread | `sim.tick` | 2040 | 0.03 | 0.14 | 0.24 | 2.65 | — |
| `great-dusk-climb` | thread | `ui.update` | 136 | 0.12 | 0.68 | 0.68 | 0.68 | — |
| `great-dusk-climb` | pass | `gpu.atmosphere` | 995 | 1.43 | 1.68 | 2.48 | 2.74 | 1 ms (OVER) |
| `great-dusk-climb` | pass | `gpu.sky` | 995 | 1.14 | 1.44 | 2.13 | 2.44 | 1.5 ms (PASS) |
| `great-dusk-climb` | pass | `gpu.terrain` | 995 | 1.24 | 2.66 | 2.78 | 3.61 | 4 ms (PASS) |
| `great-dusk-climb` | pass | `gpu.tonemap` | 996 | 1.55 | 1.80 | 2.55 | 2.85 | — |
| `great-dusk-climb` | pass | `render.encode` | 3985 | 0.29 | 1.03 | 1.76 | 10.09 | — |
| `great-dusk-climb` | pass | `render.read` | 3985 | 0.03 | 0.05 | 0.05 | 0.10 | — |
| `great-dusk-climb` | pass | `render.submit` | 3985 | 0.03 | 0.05 | 0.05 | 0.10 | — |
| `great-dusk-climb` | pass | `render.uniforms` | 3985 | 0.03 | 0.05 | 0.07 | 0.41 | — |
| `orbital-sunset-pan` | thread | `main.loaf` | 1 | 50.74 | 50.74 | 50.74 | 50.74 | — |
| `orbital-sunset-pan` | thread | `render.frame` | 2552 | 0.74 | 1.15 | 2.39 | 3.88 | 3 ms (PASS) |
| `orbital-sunset-pan` | thread | `sim.tick` | 1380 | 0.03 | 0.10 | 0.14 | 0.55 | — |
| `orbital-sunset-pan` | thread | `ui.update` | 93 | 0.11 | 0.76 | 0.76 | 0.76 | — |
| `orbital-sunset-pan` | pass | `gpu.atmosphere` | 636 | 0.97 | 1.74 | 2.17 | 2.24 | 1 ms (OVER) |
| `orbital-sunset-pan` | pass | `gpu.sky` | 636 | 0.85 | 1.58 | 1.93 | 2.02 | 1.5 ms (OVER) |
| `orbital-sunset-pan` | pass | `gpu.terrain` | 636 | 1.51 | 2.77 | 2.91 | 3.27 | 4 ms (PASS) |
| `orbital-sunset-pan` | pass | `gpu.tonemap` | 637 | 1.04 | 1.87 | 2.85 | 2.90 | — |
| `orbital-sunset-pan` | pass | `render.encode` | 2552 | 0.72 | 1.08 | 2.27 | 3.82 | — |
| `orbital-sunset-pan` | pass | `render.read` | 2552 | 0.03 | 0.05 | 0.05 | 0.10 | — |
| `orbital-sunset-pan` | pass | `render.submit` | 2552 | 0.03 | 0.05 | 0.05 | 0.21 | — |
| `orbital-sunset-pan` | pass | `render.uniforms` | 2552 | 0.03 | 0.05 | 0.07 | 0.32 | — |
| `small-ring-arch` | thread | `main.loaf` | 1 | 50.85 | 51.09 | 51.09 | 51.09 | — |
| `small-ring-arch` | thread | `render.frame` | 4073 | 1.32 | 3.48 | 4.54 | 15.57 | 3 ms (OVER) |
| `small-ring-arch` | thread | `sim.tick` | 1980 | 0.03 | 0.11 | 0.17 | 2.00 | — |
| `small-ring-arch` | thread | `ui.update` | 137 | 0.09 | 0.69 | 0.69 | 0.69 | — |
| `small-ring-arch` | pass | `gpu.atmosphere` | 1017 | 0.95 | 1.64 | 2.35 | 2.72 | 1 ms (OVER) |
| `small-ring-arch` | pass | `gpu.sky` | 1017 | 0.88 | 1.50 | 2.13 | 2.62 | 1.5 ms (PASS) |
| `small-ring-arch` | pass | `gpu.terrain` | 1017 | 0.20 | 1.95 | 2.07 | 2.07 | 4 ms (PASS) |
| `small-ring-arch` | pass | `gpu.tonemap` | 1018 | 1.02 | 1.80 | 2.69 | 2.85 | — |
| `small-ring-arch` | pass | `render.encode` | 4073 | 1.30 | 3.46 | 4.43 | 15.54 | — |
| `small-ring-arch` | pass | `render.read` | 4073 | 0.03 | 0.05 | 0.05 | 0.10 | — |
| `small-ring-arch` | pass | `render.submit` | 4073 | 0.03 | 0.05 | 0.05 | 0.05 | — |
| `small-ring-arch` | pass | `render.uniforms` | 4073 | 0.03 | 0.05 | 0.07 | 0.36 | — |

## Visual inspection notes (all 10 full-resolution screenshots, post-`#284`)

- **Clean views & all `#284` polish verified:** Zero skeleton hint or status pill; open ground/horizon/arch views across every preset; mirror-flat water (`bishop-ground`) with crisp coastal shorelines; high-contrast sunlit arches with real overview terrain/oceans (`#284` Item 4); sculpted micro-relief and calm distant horizons (`#284` Item 3).
- **`great-ground`:** Smooth sunlit pale sand foreground stretching cleanly to a soft distant coastline horizon, with the crisp segmented ring arch rising center-frame into the blue sky.
- **`great-arch`:** Clean blue morning sky with the vertical ring arch glowing brightly between crisp shadow-square eclipse gaps.
- **`orbital-ground`:** Smooth organic rolling green hills to a feathered horizon under pale blue sky, with the thin pale arch rising overhead center-frame.
- **`orbital-arch`:** Clear blue sky with a sharp thin vertical arch rising straight up center-frame.
- **`small-ground`:** Textured rolling green terrain with a pale sandy coastal patch on the right, crisp distant grey/purple horizon peaks, and the vertical arch + symmetric rim walls clearly visible overhead.
- **`small-arch`:** High-contrast narrow ring arch showing crisp green/blue overview landmass detail flanked by clean symmetric rim walls.
- **`tuned-ground`:** Rolling green terrain with clean blue water inlets on both left and right horizons and a wide translucent arch + shadow-square darkening band overhead.
- **`tuned-arch`:** Crisp tapered ring arch with distinct teal/green/sand overview patches against clear blue sky and a shadow-square darkening band near the top.
- **`bishop-ground`:** Sculpted golden sand shoreline framing a mirror-flat teal water bay (`#284` Item 2) and distant green shore, with the wide translucent Bishop arch rising behind atmospheric haze.
- **`bishop-arch`:** Wide Bishop Ring arch sweeping cleanly overhead with crisp real worldgen overview continents/seas and symmetric rim walls framing the sky.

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
