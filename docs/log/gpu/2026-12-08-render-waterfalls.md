# 2026-12-08: real GPU check — `render-waterfalls`

- **Commit:** `994b3f97c846`
- **Adapter:** apple metal-3
- **GPU timestamp queries:** supported
- **Platform:** `darwin-arm64` · **Chrome:** `159.0.8154.6 (headless: NOT a performance figure)`

## Task checklist ("Needs a real GPU")

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check render-waterfalls` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

`gpu.waterfalls` at 1080p (budget 0.4 ms laptop tier, 1 ms hero, inside the water line of 35); screenshots of a 300 m fall from its base and a rim cascade from 200 km; a 10 s capture of the mist to look for popping.

## render-waterfalls GPU check

- When: 2026-12-08T14:58:51.458Z
- Browser: 159.0.8154.6 (headless: NOT a performance figure)
- Adapter: apple metal-3
- Platform: darwin arm64
- Viewport: 1920x1080, dpr 1

### Screenshots (10 m, 300 m base, 5 km rim cascade at 200 km & close)

- `01-cascade-10m-base.png` (ribbons=1, vol=0, bb=6, encode=0.020ms)
- `02-cataract-300m-base-laptop.png` (ribbons=1, vol=0, bb=7, encode=0.030ms)
- `03-cataract-300m-base-hero.png` (ribbons=1, vol=1, bb=0, encode=0.015ms)
- `04-rim-cascade-5km-200km.png` (ribbons=1, vol=0, bb=12, encode=0.030ms)
- `05-rim-cascade-5km-close.png` (ribbons=1, vol=1, bb=0, encode=0.025ms)

- Animated 10 s mist capture: `mist-10s.webm`

### Laptop tier (1080p, soft mist billboards) — budget 0.4 ms (OVER 0.40 ms)

- 60.0 fps (16.68 ms/frame)

| Histogram | count | p50 ms | p95 ms | p99 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| gpu.atmosphere | 4 | 1.429 | 1.472 | 1.472 | 1.472 |
| gpu.sky | 4 | 1.104 | 1.268 | 1.268 | 1.268 |
| gpu.terrain | 4 | 2.050 | 2.251 | 2.251 | 2.251 |
| gpu.tonemap | 4 | 1.505 | 1.743 | 1.751 | 1.751 |
| gpu.waterfalls | 4 | 1.564 | 1.645 | 1.645 | 1.645 |
| render.encode | 15 | 0.630 | 1.216 | 1.270 | 1.270 |
| render.frame | 15 | 0.687 | 1.415 | 1.415 | 1.415 |
| render.read | 15 | 0.010 | 0.010 | 0.010 | 0.010 |
| render.submit | 15 | 0.031 | 0.110 | 0.110 | 0.110 |
| render.uniforms | 15 | 0.034 | 0.095 | 0.095 | 0.095 |

### Hero tier (1080p, ray-marched mist volume) — budget 1.0 ms (OVER 1.00 ms)

- 60.1 fps (16.65 ms/frame)

| Histogram | count | p50 ms | p95 ms | p99 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| gpu.atmosphere | 4 | 1.690 | 1.692 | 1.692 | 1.692 |
| gpu.sky | 4 | 1.340 | 1.358 | 1.358 | 1.358 |
| gpu.terrain | 4 | 2.688 | 2.689 | 2.689 | 2.689 |
| gpu.tonemap | 4 | 2.131 | 2.179 | 2.179 | 2.179 |
| gpu.waterfalls | 4 | 2.090 | 2.090 | 2.090 | 2.090 |
| render.encode | 15 | 0.492 | 0.555 | 0.555 | 0.555 |
| render.frame | 15 | 0.538 | 0.605 | 0.605 | 0.605 |
| render.read | 15 | 0.015 | 0.015 | 0.015 | 0.015 |
| render.submit | 15 | 0.027 | 0.030 | 0.030 | 0.030 |
| render.uniforms | 15 | 0.027 | 0.040 | 0.040 | 0.040 |

- Errors reported: none
