# 2026-12-08 — `render-post` (#155) Real-GPU Check (Headless Apple Metal 3)

- **When:** `2026-12-08T16:12:49.937Z` (timings & star sweep, r2 with `still: false` / `grain: 1.0` / full-window `Hist` accumulator `n=45` / `csGateBloom` indirect dispatch); `2026-12-08T15:58:44.545Z` (12 before/after `still: true` reference captures)
- **Branch / PR:** `antigravity/render-post-155` / PR #348 (`Closes #155`, post-`#152` `9f7eec7` integration + r1 Copilot fixes)
- **Browser:** Chromium `159.0.8154.6` (`headless=true`, macOS silent headless Metal 3)
- **Adapter:** `apple metal-3`
- **Platform:** `darwin arm64`
- **Commands:**
  - `node tools/bench/gpu-checks/render-post.ts --headless --seconds=2 --out=docs/log/gpu/2026-12-08-render-post` (screenshots)
  - `node tools/bench/gpu-checks/render-post.ts --headless --seconds=3 --no-shots` (round-2 timings & 6 s sweep)
- **Errors reported:** none

## Before / after reference screenshots (`1920×1080`)

All captures live in [`2026-12-08-render-post/`](./2026-12-08-render-post/) (`hud=0`, visually inspected clean):

- `first-light-before.jpg` / `first-light-after.jpg` (adapted exposure `0.691×`, EV `-0.52`)
- `into-the-star-before.jpg` / `into-the-star-after.jpg` (adapted exposure `0.391×`, EV `0.30`)
- `high-day-before.jpg` / `high-day-after.jpg` (adapted exposure `0.190×`, EV `1.34`)
- `long-dusk-before.jpg` / `long-dusk-after.jpg` (adapted exposure `2.052×`, EV `-2.10`)
- `from-the-ridge-before.jpg` / `from-the-ridge-after.jpg` (adapted exposure `0.420×`, EV `0.19`)
- `hdr-ramp-before.jpg` / `hdr-ramp-after.jpg` (adapted exposure `0.420×`, EV `0.19`) — extended ACES highlight roll-off, smooth circular Dual-Kawase bloom around the HDR disc, and damped 1 px 900-radiance fireflies via level-0 Karis weights.

## Post pass GPU time (verbatim, `still: false`, `grain: 1.0`, full 3 s window)

| Tier | Mode | Budget ms | fps | count | p50 ms | p95 ms | p99 ms | max ms | Delta vs `m1-fallback` p50 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| laptop (`1920×1080`) | `post` | 0.30 | 60.0 | 45 | 2.694 | 2.947 | 3.288 | 3.288 | `+1.361 ms` |
| laptop (`1920×1080`) | `m1-fallback` | baseline | 60.3 | 45 | 1.333 | 1.338 | 1.338 | 1.338 | `0.000 ms` |
| hero (`2560×1440`) | `post` | 0.25 | 60.0 | 45 | 4.357 | 4.896 | 5.085 | 5.085 | `+2.217 ms` |
| hero (`2560×1440`) | `m1-fallback` | baseline | 60.0 | 45 | 2.140 | 2.376 | 2.490 | 2.490 | `0.000 ms` |

> Note: Prior `15:58:44.545Z` `still: true` / 1-second-batch reading was `2.303/2.493 ms` (laptop `n=8`) and `3.936/4.041 ms` (hero `n=8`). On the isolated 60 fps-capped headless Metal 3 workbench where the Apple Silicon GPU idles in a low-frequency P-state (same baseline effect documented in `#295`), even the single-pass M1 `ToneMap` fallback reports `1.333 ms` p50 at 1080p and `2.140 ms` p50 at 1440p. Because raw p95 exceeds the `0.30 ms` / `0.25 ms` active-clock budgets (and `render-post` has not yet been measured inside the full loaded M1.5 scene or on a headed pass), PR #348 keeps the `needs-gpu-check` label.

## Star disc turn sweep (6 s away → into star → away)

- Samples: `361`
- Adapted exposure range: `0.379× – 0.617×` (`0.70 stops` total span, smooth transition, zero pumping)
- Errors reported: none
