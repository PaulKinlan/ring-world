# render-clouds GPU check

- When: 2026-12-08T19:43:38.545Z
- Browser: Chromium 159.0.8154.6 (headless)
- Adapter: `apple metal-3`
- Platform: darwin arm64
- Scene caveat: measured on standalone `workbench/clouds.html` (`AtmosphereHifiPass` + `HifiSkyPass` + synthetic `TerrainPass` + ground-shadow preview + `AtmosphereHifiApplyPass` + `CloudsPass` wired to `#154`) using `ref-high-day` framing and moving weather (wind 12× during tier timings so weather map updates run continuously); `render-taa` (#157) is not yet merged onto `main`.

## Screenshots (1280×720, 20 converged frames)

- `01-high-day-noon.jpg` — Noon open downs (`ref-high-day` framing, tuned ring, coverage 0.52, hero tier). (quarter 320×180, shadow 256²)
- `02-high-day-off.jpg` — Same framing with clouds disabled (A/B baseline). (quarter 320×180, shadow 256²)
- `03-high-day-shadow-map.jpg` — Elevated ridge (`alt = 1100 m`) with top-down transmittance inset and ground shadow preview. (quarter 320×180, shadow 256²)
- `04-first-light-trees.jpg` — Low-sun dawn (`t = 0.268`) with near conifer silhouettes (~95-145 m) in front of clouds. (quarter 320×180, shadow 256²)
- `05-into-star-silver.jpg` — Looking toward the low star (`t = 0.305`) for two-lobe HG forward silver linings. (quarter 320×180, shadow 256²)
- `06-overcast-deck.jpg` — Heavy overcast (`coverage = 0.78`, bright tops and shadowed bases). (quarter 320×180, shadow 256²)
- `07-great-ring-noon.jpg` — Great ring (`R = 9.6e11 m`) noon horizon check for float64 shell precision. (quarter 320×180, shadow 256²)

## Pass GPU time on `ref-high-day` (moving weather active)

| Tier | Quarter | Shadow | Samples | p50 ms | p95 ms | max ms | Budget ms | Status | Weather updates | FPS | tonemap p50 |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |
| laptop (1080p @ 75% internal = 1440×810) | 360×203 | 128² | 75 | 2.550 | 2.781 | 2.800 | 0.90 | OVER | 46 | 60.2 | 2.001 |
| laptop (1080p @ 100% internal = 1920×1080) | 480×270 | 128² | 74 | 3.631 | 3.885 | 4.073 | 0.90 | OVER | 46 | 60.0 | 2.875 |
| hero (1440p @ 75% internal = 1920×1080) | 480×270 | 256² | 75 | 6.226 | 6.608 | 10.364 | 1.40 | OVER | 46 | 60.1 | 4.262 |
| hero (1440p @ 100% internal = 2560×1440) | 640×360 | 256² | 73 | 7.154 | 9.419 | 9.998 | 1.40 | OVER | 46 | 60.0 | 5.303 |

- Atmosphere source: render-atmosphere-hifi (#154)
- Steady-state CPU encode (last frame): 0.015 ms
- Errors reported: none

## 6 s moving-weather capture

- Saved `clouds-weather-6s.webm` (1280×720, wind 18×, 360 frames, 72 weather updates, near trees + ground shadows enabled).
- Capture errors: none

