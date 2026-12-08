### render-water GPU check — standalone synthetic workbench (2026-12-08T19:41:11.275Z)
- Mode: `headless` | Adapter: `apple metal-3` | Timestamps: `true` | Console/page errors: `0`
- Command: `node tools/bench/gpu-checks/render-water.ts --headless --frames=90 --out=docs/log/gpu/2026-12-08-render-water`
- Note: measured on standalone synthetic workbench with inline `sceneCopy` and procedural sky-arch probe under 60 Hz headless rAF (raw idle-clock Apple Metal 3 timestamps); retaining `needs-gpu-check` for headed real-clock confirmation.

| Scene | Tier | `gpu.water` (p50/p95) | `gpu.terrain` (p50/p95) | `frame.render` CPU | Wet tiles | Budget |
| --- | --- | --- | --- | --- | ---: | ---: |
| `river-bend` | laptop (`1920x1080`) | `1.696 / 1.798 ms` (`n=22`) | `1.240 / 1.265 ms` (`n=22`) | `0.391 / 0.475 ms` (`n=90`) | 9 | `0.60 ms` |
| `river-bend` | hero (`2560x1440`) | `3.654 / 3.994 ms` (`n=23`) | `2.523 / 2.588 ms` (`n=23`) | `1.059 / 1.190 ms` (`n=90`) | 9 | `1.20 ms` |
| `stormy-sea` | laptop (`1920x1080`) | `2.323 / 2.457 ms` (`n=22`) | `1.274 / 1.298 ms` (`n=22`) | `0.395 / 0.543 ms` (`n=90`) | 20 | `0.60 ms` |
| `stormy-sea` | hero (`2560x1440`) | `5.004 / 5.417 ms` (`n=23`) | `2.472 / 2.472 ms` (`n=23`) | `1.154 / 1.384 ms` (`n=90`) | 20 | `1.20 ms` |

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/water/pass.browser.test.ts src/frame/hifi.browser.test.ts`: **2/2 files, 7/7 tests PASS (`2.12 s`)** (`src/water/pass.browser.test.ts` `3/3` `143 ms`, `src/frame/hifi.browser.test.ts` `4/4` `426 ms`).
- Visually inspected all 5 hero PNGs in `docs/log/gpu/2026-12-08-render-water/`: `water-river-bend-hero.png`, `water-mirror-lake-hero.png`, `water-stormy-sea-hero.png`, `water-glow-marsh-hero.png`, and `water-underwater-hero.png`.
