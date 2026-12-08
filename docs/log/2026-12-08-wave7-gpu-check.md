# 2026-12-08 — Wave 7 & Post-Wave-7 Integrated `main` Real-GPU Verification (Headless Apple Metal 3)

- **Author:** `[antigravity hydrogen-l-tf-xhigh]`
- **Commit tested:** `34da19050a70` (`main` after Wave 7 `#362` `render-reflections`, `#364` `render-ambient`, `#366` `render-clouds`, plus Batch A/B `#530`, `#591`, `#592`, `#598`, `#599`, `#600`/`#607`-cascade, `#622`, `#623`, `#642`, `#647`, `#650`, `#652`, `#653`, `#658`, `#664`, `#669`, `#671`, `#672`)
- **Platform & Browser:** `darwin-arm64` · Chromium `159.0.8154.6` (`headless=true`)
- **Adapter:** `apple · metal-3` (`isSoftwareAdapter: false`, `timestamps: true`)
- **Console / page / capture errors:** `0` across all runs
- **Note on existing logs & Wave 8 wiring:** Per-PR Wave 7 logs ([`docs/log/gpu/2026-12-08-render-ambient.md`](gpu/2026-12-08-render-ambient.md), [`docs/log/gpu/2026-12-08-render-clouds.md`](gpu/2026-12-08-render-clouds.md), [`docs/log/gpu/2026-12-08-render-reflections.md`](gpu/2026-12-08-render-reflections.md)) were left untouched. Re-captured standalone Wave 7 outputs sit under [`docs/log/gpu/2026-12-08-wave7-main/`](gpu/2026-12-08-wave7-main/). On `34da19050a70`, `AmbientPass`, `CloudsPass` (`ShadowResources`), and `ReflectionsPass` (`WaterPass`) are still awaiting Wave 8 integration PRs (`#702`, `AmbientResources`, `#404`), except `?flags=render-hifi` scenes where `gpu.clouds` already executes (`ref-high-day`).

## 1. Integrated `m1-integration` real-GPU check (`1920x1080`, `high`)

Command:

```bash
pnpm bench --gpu-check m1-integration --headless
```

Outputs:
- Report: [`docs/log/gpu/2026-12-08-m1-integration.md`](gpu/2026-12-08-m1-integration.md)
- Machine-readable JSON: [`docs/log/gpu/2026-12-08-m1-integration.json`](gpu/2026-12-08-m1-integration.json)
- Captures (`10` PNGs at `1920x1080`, all visually inspected): [`docs/log/gpu/2026-12-08-m1-integration/`](gpu/2026-12-08-m1-integration/)

| Scene | `render.frame` p50/p95 (`<=3 ms`) | `render.interval` p50/p95 (`<=18 ms`) | `gpu.terrain` p50/p95 (`<=4 ms`) | `gpu.sky` p50/p95 (`<=1.5 ms`) | `gpu.atmosphere` p50/p95 (`<=1 ms`) | `gpu.tonemap` p50/p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `great-noon-walk` | `0.98 / 1.63` (PASS) | `17.22 / 17.84` (PASS) | `1.95 / 2.44` (PASS) | `1.21 / 1.42` (PASS) | `1.34 / 1.61` (OVER) | `1.44 / 1.80` |
| `great-dusk-climb` | `0.29 / 1.63` (PASS) | `16.67 / 17.83` (PASS) | `2.00 / 3.00` (PASS) | `1.82 / 2.04` (OVER) | `2.01 / 2.25` (OVER) | `2.13 / 2.35` |
| `orbital-sunset-pan` | `0.96 / 1.63` (PASS) | `16.67 / 17.83` (PASS) | `2.44 / 2.78` (PASS) | `1.69 / 2.28` (OVER) | `1.94 / 2.44` (OVER) | `2.05 / 2.54` |
| `small-ring-arch` | `0.23 / 2.31` (PASS) | `16.67 / 17.84` (PASS) | `0.11 / 1.95` (PASS) | `1.24 / 1.54` (OVER) | `1.34 / 1.68` (OVER) | `1.46 / 1.79` |

Notes:
- **`render.interval`** passes **4/4** (`17.83–17.84 ms` p95), holding 60 fps presentation pacing; **`render.frame`** passes **4/4** (`1.63–2.31 ms` p95); **`gpu.terrain`** passes **4/4** (`1.95–3.00 ms` p95).
- Under 60 Hz vsync pacing on Apple Silicon Metal 3, the GPU remains in a low-frequency idle P-state (`gpu.atmosphere` / `gpu.sky` scale proportionally with `gpu.tonemap`, tracked in `#295` / `PR #704`).
- All 10 preset screenshots (`great`, `orbital`, `small`, `tuned`, `bishop` × `ground`, `arch`) show clean terrain/water/horizon shading with zero skeleton HUD; visual inspection also noted sub-pixel narrow arch lines on `great-arch` / `orbital-arch` and subtle air-shell edge curves + zenith termination on `small-arch` / `bishop-arch`.

## 2. Standalone Wave 7 GPU checks on `main@34da19050a70`

All three standalone Wave 7 scripts ran cleanly on `apple · metal-3` (`headless=true`, `0` errors) into [`docs/log/gpu/2026-12-08-wave7-main/`](gpu/2026-12-08-wave7-main/):

1. **`render-ambient` (`#158`):** `node tools/bench/gpu-checks/render-ambient.ts --headless --seconds=4 --out=docs/log/gpu/2026-12-08-wave7-main/render-ambient` -> [`report.md`](gpu/2026-12-08-wave7-main/render-ambient/report.md)
   - `hero-1440p-orbit` (2560x1440, 1280x720 half-res, 60.0 FPS): `gpu.ambient` `p50=2.958 p95=3.197 p99=3.262 max=3.691 ms` (compute `1.241/1.358 ms`, `r8unorm` blit `1.715/1.840 ms`, encode CPU `0.000/0.100 ms`, `n=240`, over `0.60 ms` budget at 60 Hz DVFS).
   - `hero-1440p-compute-only`: `p50=1.308 p95=1.384 p99=1.394 max=1.432 ms` (`n=120`).
   - `hero-1080p-orbit` (1920x1080, 960x540 half-res): `p50=1.831 p95=1.904 ms` (compute `0.773/0.807 ms`, `n=181`).
   - `laptop-1080p-bypass`: `enabled=false` (`0` GPU samples, encode CPU `0.000/0.000 ms`, `n=120`).
   - Visually inspected PNGs (`forest-ao-on.png`, `forest-ao-off.png`, `forest-split.png`, `trunk-halo-check.png`): grounded ambient contact shadows beneath trunks/logs/boulders with zero behind-trunk halo.
2. **`render-clouds` (`#159`):** `node tools/bench/gpu-checks/render-clouds.ts --headless --measure-s=6 --seconds=6 --out=docs/log/gpu/2026-12-08-wave7-main/render-clouds` -> [`render-clouds.md`](gpu/2026-12-08-wave7-main/render-clouds.md)
   - `laptop` 75% (1440x810, quarter 360x203, 128²): `p50=2.550 p95=2.781 max=2.800 ms` (budget `0.90 ms`, `n=75`, 60.2 FPS, tonemap `2.001 ms`).
   - `laptop` 100% (1920x1080, quarter 480x270, 128²): `p50=3.631 p95=3.885 max=4.073 ms` (`n=74`, 60.0 FPS, tonemap `2.875 ms`).
   - `hero` 75% (1920x1080, quarter 480x270, 256²): `p50=6.226 p95=6.608 max=10.364 ms` (budget `1.40 ms`, `n=75`, 60.1 FPS, tonemap `4.262 ms`).
   - `hero` 100% (2560x1440, quarter 640x360, 256²): `p50=7.154 p95=9.419 max=9.998 ms` (`n=73`, 60.0 FPS, tonemap `5.303 ms`).
   - Encode CPU `0.015 ms`, 6 s moving weather `clouds-weather-6s.webm` (`360` frames, `72` weather updates, `0` errors), screenshots visually inspected (`01-high-day-noon.jpg`, `03-high-day-shadow-map.jpg`, `04-first-light-trees.jpg`, `05-into-star-silver.jpg`, `06-overcast-deck.jpg`, `07-great-ring-noon.jpg`).
3. **`render-reflections` (`#160`):** `node tools/bench/gpu-checks/render-reflections.ts --headless --seconds=2 --out=docs/log/gpu/2026-12-08-wave7-main/render-reflections` -> [`render-reflections.md`](gpu/2026-12-08-wave7-main/render-reflections.md)
   - `laptop` (1920x1080, 1/2 res, budget `0.20 ms`): `p50=0.837 p95=0.962 p99=1.004 max=1.004 ms` (`n=31`, 59.9 FPS, probe rebuilds delta `0`).
   - `hero` (2560x1440, full res, budget `0.50 ms`): `p50=2.961 p95=7.032 p99=7.080 max=7.080 ms` (`n=30`, 59.9 FPS, rebuilds `0`).
   - `hero wet-shore` (2560x1440, budget `0.50 ms`): `p50=13.336 p95=20.096 p99=20.501 max=20.501 ms` (`n=30`, 59.9 FPS, rebuilds `0`).
   - Visually inspected JPGs (`ref-first-light-on.jpg`, `ref-first-light-probe.jpg`, `flat-mirror-on.jpg`, `wet-shore-on.jpg`): crisp SSR reflection registration and smooth edge blend into the sky-and-arch probe.

## 3. Full 11-scene `pnpm bench --headless --save main` baseline

Command:

```bash
pnpm bench --headless --save main
```

Saved local baseline to gitignored `.logs/bench/main.json` (`latest.json`). All **11** scenes produced `0` errors on `apple · metal-3`:

| Scene (tier, dur) | 1st frame (ms) | `render.frame` p50/p95 | `render.interval` p50/p95 | `gpu.sky` p50/p95 | `gpu.terrain` p50/p95 | `gpu.atmosphere` p50/p95 | `gpu.tonemap` p50/p95 | Extra GPU pass |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `flash-eclipse-pan` (`low`, 6s) | `561` | `0.24 / 0.64` | `17.22 / 17.83` | `0.86 / 1.22` | `0.77 / 1.16` | `0.92 / 1.55` | `0.98 / 1.80` | — |
| `great-dusk-climb` (`high`, 30s) | `265` | `0.28 / 0.81` | `16.67 / 17.83` | `0.91 / 1.26` | `1.13 / 2.17` | `1.01 / 1.35` | `1.06 / 1.38` | — |
| `great-forest-walk` (`low`, 60s) | `255` | `0.41 / 1.71` | `16.67 / 17.83` | `0.80 / 0.94` | `1.63 / 2.41` | `0.89 / 1.08` | `0.95 / 1.10` | `gpu.trees` `0.98 / 1.53` |
| `great-noon-walk` (`high`, 60s) | `249` | `0.34 / 1.06` | `16.67 / 17.83` | `0.62 / 0.65` | `1.45 / 1.61` | `0.71 / 0.75` | `0.75 / 0.81` | — |
| `orbital-sunset-pan` (`high`, 20s) | `247` | `0.37 / 0.88` | `17.22 / 17.83` | `0.91 / 1.00` | `1.55 / 1.67` | `0.98 / 1.09` | `1.04 / 1.10` | — |
| `ref-first-light` (`high`, 2s) | `238` | `0.39 / 2.21` | `17.22 / 17.83` | `0.74 / 0.78` | `1.46 / 1.54` | `0.83 / 0.90` | `0.86 / 0.94` | — |
| `ref-from-the-ridge` (`high`, 2s) | `253` | `0.34 / 1.97` | `16.67 / 16.67` | `0.90 / 0.98` | `1.23 / 1.29` | `0.99 / 1.09` | `1.03 / 1.11` | — |
| `ref-high-day` (`high`, 20s) | `244` | `0.40 / 2.50` | `17.22 / 17.84` | `0.73 / 0.85` | `1.58 / 1.75` | `0.80 / 0.91` | `1.97 / 2.19` | `gpu.clouds` `3.12 / 3.48` |
| `ref-into-the-star` (`high`, 2s) | `252` | `0.43 / 2.21` | `16.67 / 16.67` | `0.78 / 0.88` | `1.56 / 1.72` | `0.86 / 1.05` | `0.90 / 1.01` | — |
| `ref-long-dusk` (`high`, 2s) | `245` | `0.42 / 2.17` | `17.22 / 17.84` | `0.77 / 0.81` | `1.44 / 1.50` | `0.84 / 0.92` | `0.88 / 0.93` | — |
| `small-ring-arch` (`high`, 30s) | `247` | `0.24 / 1.17` | `17.22 / 17.84` | `0.59 / 0.91` | `0.10 / 1.39` | `0.64 / 0.98` | `0.69 / 0.99` | — |

Summary:
- `render.interval` p95 is **`16.67–17.84 ms` (11/11 PASS `<= 18 ms`)**, `render.frame` p95 is **`0.64–2.50 ms` (11/11 PASS `<= 3 ms`)**, `gpu.sky` p95 is **`0.65–1.26 ms` (11/11 PASS `<= 1.5 ms`)**, and `gpu.terrain` p95 is **`1.16–2.41 ms` (11/11 PASS `<= 4 ms`)**.
- **`gpu.clouds`** on integrated `ref-high-day` (`?flags=render-hifi` + clouds) measures `3.12 / 3.48 ms` (vs `1.40 ms` hero budget under 60 Hz vsync pacing); **`gpu.trees`** on `great-forest-walk` measures `0.98 / 1.53 ms`.
- Wave 7 labels (`needs-gpu-check` on `#362`, `#364`, `#366`) remain appropriate until Wave 8 wiring (`#702`, `AmbientResources`, `#404`) lands and active-clock / optimization passes on `gpu.ambient`, `gpu.clouds`, and `gpu.reflections` are profiled end-to-end.
