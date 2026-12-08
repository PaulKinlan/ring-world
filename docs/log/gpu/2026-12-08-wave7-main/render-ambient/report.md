# render-ambient GPU check (#158)

- Adapter: `apple · metal-3` (hardware, headless=true, timestamps=true)
- Browser: Chromium `159.0.8154.6`
- Hero 1440p p95 verdict (budget `<= 0.60 ms`): **OVER BUDGET**
- Console/page errors: `0`

| Run | Internal | Half-res | FPS | `gpu.ambient` (ms) | Compute (ms) | `r8unorm` blit (ms) | Encode CPU (ms) | Enabled |
| --- | --- | --- | ---: | --- | --- | --- | --- | --- |
| `hero-1440p-orbit` | 2560x1440 | 1280x720 | 60.0 | p50=2.958 p95=3.197 p99=3.262 max=3.691 ms (n=240) | p50=1.241 p95=1.358 p99=1.394 max=1.605 ms (n=240) | p50=1.715 p95=1.840 p99=1.869 max=2.087 ms (n=240) | p50=0.000 p95=0.100 p99=0.100 max=0.200 ms (n=240) | true |
| `hero-1440p-compute-only` | 2560x1440 | 1280x720 | 60.0 | p50=1.308 p95=1.384 p99=1.394 max=1.432 ms (n=120) | p50=1.308 p95=1.384 p99=1.394 max=1.432 ms (n=120) | p50=0.000 p95=0.000 p99=0.000 max=0.000 ms (n=120) | p50=0.000 p95=0.100 p99=0.100 max=0.200 ms (n=120) | true |
| `hero-1080p-orbit` | 1920x1080 | 960x540 | 60.0 | p50=1.831 p95=1.904 p99=1.922 max=1.940 ms (n=181) | p50=0.773 p95=0.807 p99=0.816 max=0.823 ms (n=181) | p50=1.059 p95=1.097 p99=1.111 max=1.128 ms (n=181) | p50=0.000 p95=0.100 p99=0.100 max=0.200 ms (n=180) | true |
| `laptop-1080p-bypass` | 1920x1080 | 960x540 | 60.0 | p50=0.000 p95=0.000 p99=0.000 max=0.000 ms (n=0) | p50=0.000 p95=0.000 p99=0.000 max=0.000 ms (n=0) | p50=0.000 p95=0.000 p99=0.000 max=0.000 ms (n=0) | p50=0.000 p95=0.000 p99=0.100 max=0.100 ms (n=120) | false |

Captures written to `docs/log/gpu/2026-12-08-wave7-main/render-ambient`: `forest-ao-on.png`, `forest-ao-off.png`, `forest-split.png`, `forest-gtao-only.png`, `forest-horizon-only.png`, `trunk-halo-check.png`, `trunk-halo-gtao.png`, `valley-bowl.png`
