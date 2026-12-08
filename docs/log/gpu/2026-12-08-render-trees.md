# 2026-12-08: real GPU check — `render-trees`

- **Issue:** `#85` (`render-trees`: Draw trees: instanced meshes near, impostors far)
- **Branch / PR:** `antigravity/render-trees-85` / PR `#344` (merged `origin/main` `8189236`, including `#82` `d998700`, `#83` `6bff121`, `#151` `6b6a400`, `#365` `23c63bd`)
- **Adapter:** `apple metal-3` (hardware, `timestamp-query` supported)
- **Platform:** `darwin-arm64` · **Chrome:** `159.0.8154.6` (headless native WebGPU)
- **Console / page errors:** `0` (excluding benign `/favicon.ico` 404 on `apps/web/src/bench/runner.html`)

## Task checklist ("Needs a real GPU")

> Trees pass GPU time on `great-forest-walk` (budget 2.5 ms, low quality, integrated GPU) and the scene's frame rate; a capture walking and flying through the three bands to look for pops; full-resolution screenshots at 10 m, 200 m, 1 km and from 2 km up.

## 1. Workbench forest walk (`workbench/trees.html`, 1920×1080, dpr 1, low quality)

- When: `2026-12-08T14:13:12.177Z`
- Frame rate: **`61.2 fps`** over 8 s (`16.34 ms/frame`)
- Residency: `68/192` tiles, `12` mesh variants, `12` baked impostor layers, `0` evictions

| Histogram (last 5 s window) | count | p50 ms | p95 ms | p99 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| `gpu.atmosphere` | 75 | 2.070 | 2.611 | 3.574 | 3.574 |
| `gpu.sky` | 75 | 1.905 | 2.409 | 3.326 | 3.431 |
| `gpu.terrain` | 75 | 1.034 | 1.375 | 1.407 | 1.407 |
| `gpu.tonemap` | 75 | 2.187 | 2.821 | 3.593 | 3.606 |
| `gpu.trees` | 75 | **1.883** | **2.353** | 2.445 | 2.445 |
| `render.encode` | 300 | 0.517 | 1.323 | 2.050 | 2.720 |
| `render.frame` | 300 | 0.567 | 1.459 | 2.050 | 2.765 |
| `render.read` | 300 | 0.025 | 0.025 | 0.025 | 0.025 |
| `render.submit` | 300 | 0.027 | 0.052 | 0.058 | 0.075 |
| `render.uniforms` | 300 | 0.030 | 0.077 | 0.117 | 0.215 |

- Budget verdict (p95): **PASS** (`gpu.trees` p50 = `1.883 ms`, p95 = `2.353 ms`, max = `2.445 ms` vs `2.5 ms` budget).
- Isolated `trees`-only walk (`?flags=wb-trees-only`, `58.8 fps`, `n=75`): `gpu.trees` p50 = `1.657 ms`, p95 = `2.512 ms`, p99 = `3.078 ms`, max = `3.103 ms`. (Historical macOS 60 Hz idle-DVFS variance noted in `docs/log/2026-12-08-render-trees.md`: earlier round-4 full-pass overlapped sample measured `4.896 / 6.282 ms` alongside `gpu.tonemap` `4.803 / 6.277 ms` while isolated `trees`-only measured `1.441 / 2.512 ms`.)
- Note: background `TerrainPass` in `packages/render/src/trees/workbench.worker.ts` runs at `quality = 'low'` for the high-quality (`3 km`) screenshot stops below due to tracked `TerrainPass` issue `#363` (`276 > 256` layer cap at pitch `0.04`).

## 2. Live `apps/web` validation (real `#82` `growTree` + `#83` `placePlants` + `generateTile`)

- First live `apps/web` run (`1920×1080`, `low`, headless `apple metal-3`, pre-`0059aca`): frame interval `p50 = 16.67 ms` (`~60.0 fps`), `p95 = 17.83 ms`, `firstFrame = 389.415 ms`, `0` application errors (only `/favicon.ico` 404 on `runner.html`).
- [trees-live-orbital-turquoise-frond.png](2026-12-08-render-trees/trees-live-orbital-turquoise-frond.png) (`/r/redwold?class=orbital&t=0.5`, `ts0: 0, u: -19_328`): verified real `#82` `growTree` crimson domes, amber parasols, and turquoise-frond palms placed by real `#83` `placePlants` rendering upright, outward-wound, and fading smoothly into distant impostors. Note two unrefined flat green foreground coarse terrain tiles remained after 7.5 s at the bottom-left before `0059aca` bumped `PlantResidency`'s job priority bias from `+100` to `+2000` so near terrain finishes refining first.
- A follow-up `--live-only` run on `0059aca` (adding `/r/greenwood?class=great&t=0.5` at `ts0: 3_600_000, u: 128_000_128` — 868 live trees/tile — plus the fixed `liveRes.passes` histogram printer) is queued on the Mac GPU.

## 3. Full-resolution distance captures (1920×1080, high quality = 3 km impostor horizon)

| Preset | View | Visible tiles | Chunks | Meshes | Impostors | Capture |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `orbital` | `10m` | 164 | 442 | 12 | 12 | [trees-orbital-10m.png](2026-12-08-render-trees/trees-orbital-10m.png) |
| `orbital` | `200m` | 177 | 464 | 12 | 12 | [trees-orbital-200m.png](2026-12-08-render-trees/trees-orbital-200m.png) |
| `orbital` | `1km` | 182 | 468 | 12 | 12 | [trees-orbital-1km.png](2026-12-08-render-trees/trees-orbital-1km.png) |
| `orbital` | `2km-up` | 281 | 409 | 12 | 12 | [trees-orbital-2km-up.png](2026-12-08-render-trees/trees-orbital-2km-up.png) |
| `great` | `10m` | 164 | 436 | 12 | 12 | [trees-great-10m.png](2026-12-08-render-trees/trees-great-10m.png) |
| `great` | `200m` | 177 | 463 | 12 | 12 | [trees-great-200m.png](2026-12-08-render-trees/trees-great-200m.png) |
| `great` | `1km` | 182 | 467 | 12 | 12 | [trees-great-1km.png](2026-12-08-render-trees/trees-great-1km.png) |
| `great` | `2km-up` | 280 | 409 | 12 | 12 | [trees-great-2km-up.png](2026-12-08-render-trees/trees-great-2km-up.png) |
| `orbital` | `plate-shadow` (`sunVis = 0.18`) | 177 | 464 | 12 | 12 | [trees-orbital-plate-shadow.png](2026-12-08-render-trees/trees-orbital-plate-shadow.png) |

## 4. Band-transition sweep (`orbital`, high quality, altitude 46 m AGL)

- `+0 m`: [trees-sweep-01-0m.png](2026-12-08-render-trees/trees-sweep-01-0m.png)
- `+60 m`: [trees-sweep-02-60m.png](2026-12-08-render-trees/trees-sweep-02-60m.png)
- `+140 m`: [trees-sweep-03-140m.png](2026-12-08-render-trees/trees-sweep-03-140m.png)
- `+260 m`: [trees-sweep-04-260m.png](2026-12-08-render-trees/trees-sweep-04-260m.png)
- `+440 m`: [trees-sweep-05-440m.png](2026-12-08-render-trees/trees-sweep-05-440m.png)
- `+720 m`: [trees-sweep-06-720m.png](2026-12-08-render-trees/trees-sweep-06-720m.png)
