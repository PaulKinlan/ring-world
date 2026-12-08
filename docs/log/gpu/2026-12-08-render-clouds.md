# render-clouds GPU check

- When: 2026-12-08T14:57:56.814Z (round 3 — wired to merged `render-atmosphere-hifi` `#154`)
- Browser: Chromium 159.0.8154.6 (headless)
- Adapter: `apple metal-3`
- Platform: darwin arm64
- Scene caveat: measured on standalone `workbench/clouds.html` (`AtmosphereHifiPass` + `HifiSkyPass` + synthetic `TerrainPass` + ground-shadow preview + `AtmosphereHifiApplyPass` + `CloudsPass` wired via `setAtmosphereSource(hifiAtmosPass)`) using `ref-high-day` framing and moving weather (wind 12× during tier timings so weather map updates run continuously); `render-taa` (#157) and `render-hifi-integration` (#152) are not yet merged onto `main`.
- **Contention disclosure (round 3 timings):** the `14:57:56Z` `--no-video` run overlapped in time with another worker's headless Chromium GPU capture (`render-waterfalls`, board `#806`/`#807` 5 s lock race). Screenshots (`01`–`07`) are deterministic and unaffected visually; round-3 timing rows below are recorded verbatim as **CONTENDED** alongside the clean single-tenant round-2 (`629c4ec`, M1 sky fallback) table. A clean single-tenant `#154`+`#157`+`#152` capture will be taken before marking PR `#366` ready.

## Screenshots (1280×720, 20 converged frames, `render-atmosphere-hifi` `#154`)

- `01-high-day-noon.jpg` — Noon open downs (`ref-high-day` framing, tuned ring, coverage 0.52, hero tier). (quarter 320×180, shadow 256²)
- `02-high-day-off.jpg` — Same framing with clouds disabled (A/B baseline). (quarter 320×180, shadow 256²)
- `03-high-day-shadow-map.jpg` — Elevated ridge (`alt = 1100 m`) with top-down transmittance inset and ground shadow preview. (quarter 320×180, shadow 256²)
- `04-first-light-trees.jpg` — Low-sun dawn (`t = 0.268`) with near conifer silhouettes (~95-145 m) in front of clouds. (quarter 320×180, shadow 256²)
- `05-into-star-silver.jpg` — Looking toward the low star (`t = 0.305`) for two-lobe HG forward silver linings. (quarter 320×180, shadow 256²)
- `06-overcast-deck.jpg` — Heavy overcast (`coverage = 0.78`, bright tops and shadowed bases). (quarter 320×180, shadow 256²)
- `07-great-ring-noon.jpg` — Great ring (`R = 9.6e11 m`) noon horizon check for float64 shell precision. (quarter 320×180, shadow 256²)

## Pass GPU time on `ref-high-day` (moving weather active)

### Round 3 — `render-atmosphere-hifi` (`#154`) wired (**CONTENDED**, overlapped `#806`/`#807`)

| Tier | Quarter | Shadow | Samples | p50 ms | p95 ms | max ms | Budget ms | Status | Weather updates | FPS | tonemap p50 |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |
| laptop (1080p @ 75% internal = 1440×810) | 360×203 | 128² | 81 | 1.438 | 4.048 | 4.226 | 0.90 | OVER (contended) | 46 | 59.9 | 1.115 |
| laptop (1080p @ 100% internal = 1920×1080) | 480×270 | 128² | 74 | 2.654 | 3.706 | 4.105 | 0.90 | OVER (contended) | 46 | 60.0 | 2.098 |
| hero (1440p @ 75% internal = 1920×1080) | 480×270 | 256² | 72 | 2.124 | 6.385 | 6.951 | 1.40 | OVER (contended) | 46 | 59.9 | 1.476 |
| hero (1440p @ 100% internal = 2560×1440) | 640×360 | 256² | 73 | 3.628 | 10.050 | 10.185 | 1.40 | OVER (contended) | 46 | 60.0 | 2.570 |

- Atmosphere source: `render-atmosphere-hifi` (`#154`)
- Steady-state CPU encode (last frame): 0.020 ms
- Errors reported: none

### Round 2 baseline — clean single-tenant (`629c4ec`, standalone `SKY_ATMOS_WGSL` fallback)

| Tier | Quarter | Shadow | Samples | p50 ms | p95 ms | max ms | Budget ms | Status | Weather updates | FPS | tonemap p50 |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |
| laptop (1080p @ 75% internal = 1440×810) | 360×203 | 128² | 75 | 2.530 | 2.919 | 3.750 | 0.90 | OVER | 46 | 60.0 | 1.957 |
| laptop (1080p @ 100% internal = 1920×1080) | 480×270 | 128² | 73 | 2.194 | 4.506 | 5.700 | 0.90 | OVER | 46 | 60.0 | 1.734 |
| hero (1440p @ 75% internal = 1920×1080) | 480×270 | 256² | 72 | 3.862 | 7.226 | 7.633 | 1.40 | OVER | 46 | 60.1 | 2.904 |
| hero (1440p @ 100% internal = 2560×1440) | 640×360 | 256² | 74 | 4.514 | 8.988 | 9.750 | 1.40 | OVER | 46 | 60.1 | 3.335 |

## 20 s moving-weather capture (retained from clean round-2 `629c4ec` run)

- Saved `clouds-weather-20s.webm` (1280×720, wind 18×, 1200 frames, 240 weather updates, near trees + ground shadows enabled, 0 errors). Will be re-recorded with `#154`+`#157`+`#152` together once upstream integration lands.
