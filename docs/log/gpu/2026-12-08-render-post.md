# 2026-12-08 — `render-post` (#155) Real-GPU Check (Headless Apple Metal 3)

- **When:** `2026-12-08T15:58:44.545Z`
- **Branch / PR:** `antigravity/render-post-155` / PR #348 (`Closes #155`, post-`#152` `9f7eec7` integration)
- **Browser:** Chromium `159.0.8154.6` (`headless=true`, macOS silent headless Metal 3)
- **Adapter:** `apple metal-3`
- **Platform:** `darwin arm64`
- **Command:** `node tools/bench/gpu-checks/render-post.ts --headless --seconds=2 --out=docs/log/gpu/2026-12-08-render-post`
- **Errors reported:** none

## Before / after reference screenshots (`1920×1080`)

All captures live in [`2026-12-08-render-post/`](./2026-12-08-render-post/) (`hud=0`, visually inspected clean):

- `first-light-before.jpg` / `first-light-after.jpg` (adapted exposure `0.691×`, EV `-0.52`)
- `into-the-star-before.jpg` / `into-the-star-after.jpg` (adapted exposure `0.391×`, EV `0.30`)
- `high-day-before.jpg` / `high-day-after.jpg` (adapted exposure `0.190×`, EV `1.34`)
- `long-dusk-before.jpg` / `long-dusk-after.jpg` (adapted exposure `2.052×`, EV `-2.10`)
- `from-the-ridge-before.jpg` / `from-the-ridge-after.jpg` (adapted exposure `0.420×`, EV `0.19`)
- `hdr-ramp-before.jpg` / `hdr-ramp-after.jpg` (adapted exposure `0.420×`, EV `0.19`) — extended ACES highlight roll-off, smooth circular Dual-Kawase bloom around the HDR disc, and damped 1 px 900-radiance fireflies via level-0 Karis weights.

## Post pass GPU time (verbatim)

| Tier | Mode | Budget ms | fps | count | p50 ms | p95 ms | p99 ms | max ms | Delta vs `m1-fallback` p50 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| laptop (`1920×1080`) | `post` | 0.30 | 30.4 | 8 | 2.303 | 2.493 | 2.493 | 2.493 | `+0.990 ms` |
| laptop (`1920×1080`) | `m1-fallback` | baseline | 29.7 | 7 | 1.313 | 1.313 | 1.313 | 1.313 | `0.000 ms` |
| hero (`2560×1440`) | `post` | 0.25 | 30.3 | 8 | 3.936 | 4.041 | 4.041 | 4.041 | `+1.805 ms` |
| hero (`2560×1440`) | `m1-fallback` | baseline | 29.9 | 7 | 2.131 | 3.471 | 3.471 | 3.471 | `0.000 ms` |

> Note: On the isolated ~30 fps headless Metal 3 workbench where the Apple Silicon GPU idles in a low-frequency P-state (same baseline effect documented in `#295`), even the single-pass M1 `ToneMap` fallback reports `1.313 ms` p50 at 1080p and `2.131 ms` p50 at 1440p. Because raw p95 exceeds the `0.30 ms` / `0.25 ms` active-clock budgets (and `render-post` has not yet been measured inside the full loaded M1.5 scene or on a headed pass), PR #348 keeps the `needs-gpu-check` label.

## Star disc turn sweep (6 s away → into star → away)

- Samples: `180`
- Adapted exposure range: `0.394× – 0.615×` (`0.64 stops` total span, smooth transition, zero pumping)
- Errors reported: none
