# 2026-12-08: real GPU check — `render-shadows`

- **Commit:** `c0be7e824423`
- **Adapter:** apple metal-3
- **GPU timestamp queries:** supported
- **Platform:** `darwin-arm64` · **Chrome:** `159.0.8154.6 (headless: NOT a performance figure)`

## Task checklist ("Needs a real GPU")

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check render-shadows` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Shadows GPU time per tier (laptop 0.6 ms, hero 1.2 ms) on `ref-first-light` and `great-forest-walk`; a capture of the star moving across a forest edge for shimmer.

## render-shadows GPU check

- When: 2026-12-08T14:44:06.077Z
- Browser: 159.0.8154.6 (headless: NOT a performance figure)
- Adapter: apple metal-3
- Platform: darwin arm64
- Scene: synthetic `workbench/shadows.html` (`FunctionTerrainSource` + 13 box casters; `ref-first-light` and `great-forest-walk` require `render-trees` and lit `shadowAt` wiring not yet on `main`)

### Tier GPU time (`gpu.shadows`, scored on p95 against `GPU_PASS_BUDGETS_MS`)

| Tier | Resolution | Mode | FPS | n | p50 ms | p95 ms | max ms | Budget (p95) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| laptop (`low`) | 1920x1080 | walk (cascades + periodic HF) | 60.0 | 90 | 0.209 | 0.236 | 0.236 | 0.6 ms (PASS) |
| laptop (`low`) | 1920x1080 | star sweep (cascades + continuous HF) | 60.1 | 45 | 0.418 | 0.786 | 1.250 | 0.6 ms (OVER) |
| hero (`high`) | 2560x1440 | walk (cascades + periodic HF) | 60.1 | 90 | 1.345 | 1.942 | 1.962 | 1.2 ms (OVER) |
| hero (`high`) | 2560x1440 | star sweep (cascades + continuous HF) | 59.9 | 45 | 1.657 | 2.357 | 2.937 | 1.2 ms (OVER) |

### laptop (1920x1080, `low`) histograms

| Histogram | count | p50 ms | p95 ms | p99 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| gpu.shadow-lit | 90 | 1.062 | 1.068 | 1.068 | 1.068 |
| gpu.shadows | 90 | 0.209 | 0.236 | 0.236 | 0.236 |
| gpu.tonemap | 90 | 0.982 | 0.982 | 0.982 | 0.982 |
| render.encode | 361 | 0.079 | 0.091 | 0.099 | 0.135 |
| render.frame | 361 | 0.123 | 0.147 | 0.160 | 0.185 |
| render.read | 361 | 0.010 | 0.010 | 0.010 | 0.010 |
| render.submit | 361 | 0.027 | 0.040 | 0.040 | 0.040 |
| render.uniforms | 361 | 0.027 | 0.050 | 0.050 | 0.050 |

### hero (2560x1440, `high`) histograms

| Histogram | count | p50 ms | p95 ms | p99 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| gpu.shadow-lit | 90 | 1.973 | 2.046 | 3.686 | 3.785 |
| gpu.shadows | 90 | 1.345 | 1.942 | 1.962 | 1.962 |
| gpu.tonemap | 90 | 1.852 | 2.046 | 3.686 | 3.777 |
| render.encode | 361 | 0.085 | 0.383 | 2.694 | 3.745 |
| render.frame | 361 | 0.140 | 0.650 | 4.455 | 4.560 |
| render.read | 361 | 0.015 | 0.020 | 0.020 | 0.020 |
| render.submit | 361 | 0.027 | 0.052 | 0.597 | 4.235 |
| render.uniforms | 361 | 0.028 | 0.054 | 0.645 | 1.835 |

### Angle screenshots & shimmer capture

- [`angle-60deg-laptop.png`](2026-12-08-render-shadows/angle-60deg-laptop.png)
- [`angle-30deg-laptop.png`](2026-12-08-render-shadows/angle-30deg-laptop.png)
- [`angle-12deg-laptop.png`](2026-12-08-render-shadows/angle-12deg-laptop.png)
- [`angle-04deg-laptop.png`](2026-12-08-render-shadows/angle-04deg-laptop.png)
- [`debug-hf-levels-12deg.png`](2026-12-08-render-shadows/debug-hf-levels-12deg.png)
- [`debug-cascades-12deg.png`](2026-12-08-render-shadows/debug-cascades-12deg.png)
- [`angle-12deg-hero.png`](2026-12-08-render-shadows/angle-12deg-hero.png)
- [`shimmer-star-sweep.webm`](2026-12-08-render-shadows/shimmer-star-sweep.webm)

![angle-04deg-laptop](2026-12-08-render-shadows/angle-04deg-laptop.png)
![angle-12deg-laptop](2026-12-08-render-shadows/angle-12deg-laptop.png)
![angle-12deg-hero](2026-12-08-render-shadows/angle-12deg-hero.png)
![debug-cascades-12deg](2026-12-08-render-shadows/debug-cascades-12deg.png)
![debug-hf-levels-12deg](2026-12-08-render-shadows/debug-hf-levels-12deg.png)

- Errors reported: none
