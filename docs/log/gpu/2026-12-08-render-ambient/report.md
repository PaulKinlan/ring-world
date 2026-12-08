# render-ambient GPU check (#158)

- Adapter: `apple · metal-3` (hardware, headless=true, timestamps=true)
- Browser: Chromium `159.0.8154.6`
- Hero 1440p p95 verdict (budget `<= 0.60 ms`): **OVER BUDGET**
- Console/page errors: `0`

| Run | Internal | Half-res | FPS | `gpu.ambient` (ms) | Compute (ms) | `r8unorm` blit (ms) | Encode CPU (ms) | Enabled |
| --- | --- | --- | ---: | --- | --- | --- | --- | --- |
| `hero-1440p-orbit` | 2560x1440 | 1280x720 | 60.0 | p50=2.940 p95=3.145 p99=3.501 max=5.519 ms (n=241) | p50=1.233 p95=1.331 p99=1.389 max=2.521 ms (n=241) | p50=1.707 p95=1.814 p99=1.994 max=3.041 ms (n=241) | p50=0.000 p95=0.100 p99=0.100 max=0.200 ms (n=240) | true |
| `hero-1440p-compute-only` | 2560x1440 | 1280x720 | 60.0 | p50=1.235 p95=2.492 p99=2.507 max=2.513 ms (n=121) | p50=1.235 p95=2.492 p99=2.507 max=2.513 ms (n=121) | p50=0.000 p95=0.000 p99=0.000 max=0.000 ms (n=121) | p50=0.000 p95=0.100 p99=0.100 max=0.200 ms (n=120) | true |
| `hero-1080p-orbit` | 1920x1080 | 960x540 | 60.0 | p50=1.795 p95=1.833 p99=4.313 max=4.344 ms (n=182) | p50=0.757 p95=0.776 p99=2.016 max=2.028 ms (n=182) | p50=1.038 p95=1.058 p99=2.297 max=2.316 ms (n=182) | p50=0.000 p95=0.100 p99=0.100 max=0.100 ms (n=181) | true |
| `laptop-1080p-bypass` | 1920x1080 | 960x540 | 60.0 | p50=0.000 p95=0.000 p99=0.000 max=0.000 ms (n=0) | p50=0.000 p95=0.000 p99=0.000 max=0.000 ms (n=0) | p50=0.000 p95=0.000 p99=0.000 max=0.000 ms (n=0) | p50=0.000 p95=0.100 p99=0.100 max=0.100 ms (n=120) | false |

Captures written to `docs/log/gpu/2026-12-08-render-ambient`: `forest-ao-on.png`, `forest-ao-off.png`, `forest-split.png`, `forest-gtao-only.png`, `forest-horizon-only.png`, `trunk-halo-check.png`, `trunk-halo-gtao.png`, `valley-bowl.png`
