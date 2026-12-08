# 2026-12-08: real GPU check — `render-waterfalls`

- **Adapter:** apple metal-3
- **GPU timestamp queries:** supported
- **Platform:** `darwin-arm64` · **Chrome:** `159.0.8154.6 (headless: NOT a performance figure)`
- **Scope:** Post-`PR #404` (`render-water`) integration with `SkyPass`, `TerrainPass`, `SceneCopyPass`, `WaterPass`, `AtmospherePass`, and `WaterfallsPass` (`connectWaterPass` + `rapidsBoostAt`). Retains `needs-gpu-check` until uncapped non-headless 1080p verification runs on Paul's machine.

## Task checklist ("Needs a real GPU")

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check render-waterfalls` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

`gpu.waterfalls` at 1080p (budget 0.4 ms laptop tier, 1 ms hero, inside the water line of 35); screenshots of a 300 m fall from its base and a rim cascade from 200 km; a 10 s capture of the mist to look for popping.

## render-waterfalls GPU check

- When: 2026-12-08T20:01:42.804Z
- Browser: 159.0.8154.6 (headless: NOT a performance figure)
- Adapter: apple metal-3
- Platform: darwin arm64
- Viewport: 1920x1080, dpr 1

### Screenshots (10 m, 300 m base, 5 km rim cascade at 200 km & close)

- `01-cascade-10m-base.png` (ribbons=1, vol=0, bb=6, encode=0.025ms)
- `02-cataract-300m-base-laptop.png` (ribbons=1, vol=0, bb=7, encode=0.010ms)
- `03-cataract-300m-base-hero.png` (ribbons=1, vol=1, bb=0, encode=0.010ms)
- `04-rim-cascade-5km-200km.png` (ribbons=1, vol=0, bb=11, encode=0.020ms)
- `05-rim-cascade-5km-close.png` (ribbons=1, vol=1, bb=0, encode=0.020ms)

- Animated 10 s mist capture: `mist-10s.webm`

### Laptop tier (1080p, soft mist billboards) — budget 0.4 ms (OVER 0.40 ms, idle-clock DVFS headless)

- 60.0 fps (16.68 ms/frame)

| Histogram | count | p50 ms | p95 ms | p99 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| gpu.atmosphere | 4 | 1.505 | 1.517 | 1.517 | 1.517 |
| gpu.scene-copy | 4 | 0.000 | 0.000 | 0.000 | 0.000 |
| gpu.sky | 4 | 1.448 | 1.473 | 1.473 | 1.473 |
| gpu.terrain | 4 | 2.478 | 2.478 | 2.478 | 2.478 |
| gpu.tonemap | 4 | 1.802 | 1.831 | 1.831 | 1.831 |
| gpu.water | 4 | 1.802 | 1.850 | 1.850 | 1.850 |
| gpu.waterfalls | 4 | 1.668 | 1.721 | 1.721 | 1.721 |
| render.encode | 15 | 0.465 | 0.606 | 0.610 | 0.610 |
| render.frame | 15 | 0.503 | 0.674 | 0.675 | 0.675 |
| render.read | 15 | 0.010 | 0.010 | 0.010 | 0.010 |
| render.submit | 15 | 0.027 | 0.030 | 0.030 | 0.030 |
| render.uniforms | 15 | 0.027 | 0.045 | 0.045 | 0.045 |

### Hero tier (1080p, ray-marched mist volume) — budget 1.0 ms (OVER 1.00 ms, idle-clock DVFS headless)

- 60.0 fps (16.67 ms/frame)

| Histogram | count | p50 ms | p95 ms | p99 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| gpu.atmosphere | 3 | 1.534 | 1.548 | 1.548 | 1.548 |
| gpu.scene-copy | 3 | 0.000 | 0.000 | 0.000 | 0.000 |
| gpu.sky | 3 | 1.826 | 1.857 | 1.857 | 1.857 |
| gpu.terrain | 3 | 2.904 | 2.940 | 2.940 | 2.940 |
| gpu.tonemap | 3 | 1.973 | 2.035 | 2.035 | 2.035 |
| gpu.water | 3 | 2.131 | 2.144 | 2.144 | 2.144 |
| gpu.waterfalls | 3 | 1.935 | 1.937 | 1.937 | 1.937 |
| render.encode | 15 | 0.907 | 0.964 | 0.980 | 0.980 |
| render.frame | 15 | 0.941 | 1.014 | 1.020 | 1.020 |
| render.read | 15 | 0.005 | 0.005 | 0.005 | 0.005 |
| render.submit | 15 | 0.025 | 0.025 | 0.025 | 0.025 |
| render.uniforms | 15 | 0.027 | 0.035 | 0.035 | 0.035 |

- Errors reported: none
