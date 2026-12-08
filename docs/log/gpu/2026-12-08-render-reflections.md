# 2026-12-08 — `render-reflections` (#160) Real-GPU Check (Headless Apple Metal 3)

- **When:** `2026-12-08T16:19:57.554Z` (clean single-tenant capture, full 3 s `Hist` window `n=45`, `still: false` during timings / `still: true` for captures)
- **Branch / PR:** `antigravity/render-reflections-160` / PR #362 (`Closes #160`, merged through `origin/main` `683b79f` incl. `#152` `render-hifi-integration` + `#154` `render-atmosphere-hifi` `SkyViewLUT` hookup)
- **Browser:** Chromium `159.0.8154.6` (`headless=true`, macOS silent headless Metal 3)
- **Adapter:** `apple metal-3`
- **Platform:** `darwin arm64`
- **Command:** `node tools/bench/gpu-checks/render-reflections.ts --headless --seconds=3 --out=docs/log/gpu/2026-12-08-render-reflections`
- **Errors reported:** none

## Screenshots (`1920×1080`)

All 7 captures live in [`2026-12-08-render-reflections/`](./2026-12-08-render-reflections/) (`hud=0`, visually inspected clean):

- `ref-first-light-off.jpg` — baseline flat water without reflections.
- `ref-first-light-on.jpg` — Hi-Z water SSR of banded mountains & crimson treeline smoothly fading near screen edges into the pre-filtered octahedral sky-and-arch probe.
- `ref-first-light-probe.jpg` — probe-only fallback view showing the overhead curved ring arch smoothly reflected with zero horizon seam.
- `ref-first-light-split.jpg` — 50/50 off vs on split-screen comparison.
- `into-the-star-on.jpg` — backlit rippled valley reflection with warm sky glow and smooth edge transition.
- `flat-mirror-on.jpg` — striped reference pillar mirror-alignment test (exact vertical registration across all interior pillars, smooth screen-edge fade on the rightmost pillar into the arch probe).
- `wet-shore-on.jpg` — hero-tier wet-opaque shoreline rock SSR reflecting the low star halo alongside lake SSR.

## Reflections pass GPU time (verbatim)

| Tier | Budget ms | fps | count | p50 ms | p95 ms | p99 ms | max ms | probe rebuilds delta |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| laptop (`1920×1080`, 1/2 res) | 0.20 | 60.0 | 45 | 0.843 | 0.874 | 0.907 | 0.907 | 0 |
| hero (`2560×1440`, full res) | 0.50 | 60.0 | 45 | 3.589 | 5.941 | 6.432 | 6.518 | 0 |
| hero wet-shore (`2560×1440`) | 0.50 | 60.3 | 45 | 8.900 | 11.140 | 11.478 | 11.478 | 0 |

> Note: Steady-state octahedral probe rebuild delta is `0` across all three 3-second windows. On the isolated 60 fps-capped headless Metal 3 workbench where the Apple Silicon GPU stays in a low-frequency idle P-state (same baseline effect documented in `#295`), raw timings exceed the `0.20 ms` / `0.50 ms` active-clock targets (and hero wet-shore traces full-resolution glossy opaque rays across the entire wet shoreline foreground). PR #362 keeps the `needs-gpu-check` label pending integrated active-clock profiling inside the full M1.5 scene (plus follow-up optimization if hero/wet-shore remain above active-clock budget).
