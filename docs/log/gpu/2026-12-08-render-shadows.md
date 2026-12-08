# 2026-12-08: real GPU check — `render-shadows`

- **Commit:** `r2 post-Copilot verification (antigravity/render-shadows-156)`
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

- When: 2026-12-08T16:23:54.064Z
- Browser: 159.0.8154.6 (headless: NOT a performance figure)
- Adapter: apple metal-3
- Platform: darwin arm64
- Scene: synthetic `workbench/shadows.html` (`FunctionTerrainSource` + 13 box casters; `ref-first-light` and `great-forest-walk` require `render-trees` and lit `shadowAt` wiring not yet on `main`)

### Tier GPU time (`gpu.shadows`, scored on p95 against `GPU_PASS_BUDGETS_MS`)

| Tier | Resolution | Mode | FPS | n | p50 ms | p95 ms | max ms | Budget (p95) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| laptop (`low`) | 1920x1080 | walk (cascades + 2 HF updates) | 60.0 | 90 | 0.208 | 0.426 | 1.629 | 0.6 ms (PASS) |
| laptop (`low`) | 1920x1080 | star sweep (cascades + continuous HF) | 59.9 | 45 | 0.451 | 0.509 | 0.516 | 0.6 ms (PASS) |
| hero (`high`) | 2560x1440 | walk (cascades + 2 HF updates) | 60.0 | 91 | 1.375 | 1.504 | 1.642 | 1.2 ms (OVER) |
| hero (`high`) | 2560x1440 | star sweep (cascades + continuous HF) | 60.0 | 45 | 1.612 | 1.938 | 1.938 | 1.2 ms (OVER) |

### laptop (1920x1080, `low`) histograms

| Histogram | count | p50 ms | p95 ms | p99 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| gpu.shadow-lit | 90 | 1.064 | 1.361 | 1.656 | 1.656 |
| gpu.shadows | 90 | 0.208 | 0.426 | 1.629 | 1.629 |
| gpu.tonemap | 90 | 0.985 | 1.259 | 2.138 | 2.142 |
| render.encode | 360 | 0.074 | 0.236 | 0.279 | 0.310 |
| render.frame | 360 | 0.124 | 0.393 | 0.456 | 0.470 |
| render.read | 360 | 0.015 | 0.015 | 0.015 | 0.015 |
| render.submit | 360 | 0.027 | 0.053 | 0.081 | 0.090 |
| render.uniforms | 360 | 0.027 | 0.090 | 0.106 | 0.170 |

### hero (2560x1440, `high`) histograms

| Histogram | count | p50 ms | p95 ms | p99 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| gpu.shadow-lit | 91 | 1.973 | 2.009 | 2.009 | 2.009 |
| gpu.shadows | 91 | 1.375 | 1.504 | 1.642 | 1.642 |
| gpu.tonemap | 91 | 1.940 | 2.025 | 2.025 | 2.025 |
| render.encode | 360 | 0.069 | 0.254 | 0.312 | 0.335 |
| render.frame | 360 | 0.114 | 0.431 | 0.517 | 0.570 |
| render.read | 360 | 0.025 | 0.025 | 0.025 | 0.025 |
| render.submit | 360 | 0.029 | 0.060 | 0.084 | 0.090 |
| render.uniforms | 360 | 0.032 | 0.098 | 0.124 | 0.180 |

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
