# 2026-12-08: real GPU check — `render-taa`

- **Commit:** `e876114c2f83`
- **Adapter:** apple metal-3
- **GPU timestamp queries:** supported
- **Platform:** `darwin-arm64` · **Chrome:** `159.0.8154.6 (headless)`

## Task checklist ("Needs a real GPU")

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check render-taa` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Resolve pass GPU time (laptop 0.4 ms, hero 0.35 ms at output resolution); a 10 s walk capture on `ref-first-light` for ghosting and shimmer; the internal resolution trace while walking.

## render-taa GPU check

- When: 2026-12-08T16:00:13.955Z
- Browser: 159.0.8154.6 (headless)
- Adapter: apple metal-3
- Platform: darwin arm64
- Scene: the workbench test scene (`packages/render/workbench/resolve.html`), walking camera

### Resolve pass GPU time

| Histogram | tier | output | internal | samples | p50 ms | p95 ms | max ms | budget ms | |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| gpu.resolve | laptop | 1920x1080 | 1152x648 (60%) | 60 | 1.069 | 2.059 | 2.432 | 0.40 | **OVER** |
| gpu.resolve | laptop | 1920x1080 | 1440x810 (75%) | 60 | 1.163 | 2.683 | 3.769 | 0.40 | **OVER** |
| gpu.resolve | hero | 2560x1440 | 1920x1080 (75%) | 60 | 1.825 | 3.794 | 4.143 | 0.35 | **OVER** |
| gpu.resolve | hero | 2560x1440 | 2560x1440 (100%) | 60 | 4.315 | 4.792 | 6.632 | 0.35 | **OVER** |

Times are from timestamp queries on the resolve render pass alone, one frame in four. Chrome rounds timestamps to 0.1 ms unless WebGPU developer features are on, so the percentiles step in tenths.

### Internal resolution while walking (10 s, hero tier, 2560x1440)

- Scene and resolve at 100%: 5.84 ms p50. Budget set to 4.22 ms.
- Trace: 100% at frame 0, 95% at frame 29, 90% at frame 59, 85% at frame 89, 80% at frame 119, 75% at frame 149.
- 600 frames at 60 fps; 5 steps down, 0 up; changes of direction: 0; fewest frames between steps: 30 (limit 30).
- Settled at 75% (1920x1080): scene and resolve 4.56 ms p50.

### Screenshots and walk capture

- `split-walk-60.png`: walking, 60% internal: anti-aliased left, plain upscale right
- `split-walk-60-zoom4.png`: the same, middle of the picture magnified 4x
- `split-still-60-zoom4.png`: still camera, 60% internal, 4x
- `taa-walk-75.png`: walking, 75% internal, anti-aliased
- `reference-walk.png`: reference: 36 samples per pixel
- `walk-split-60.webm`: 10 s walk, 60% internal: anti-aliased left, plain upscale right

- Errors reported: none

### Integrated ref-first-light walk (10 s, laptop tier, ?flags=taa,render-hifi)

- Adapter: apple metal-3
- First frame: 439.8 ms
- `gpu.resolve`: count=155, p50=1.757 ms, p95=2.611 ms, max=4.181 ms
- `gpu.prepass`: count=155, p50=1.032 ms, p95=1.179 ms, max=2.347 ms
- `render.frame`: p50=0.464 ms, p95=3.810 ms
- `render.interval`: p50=16.670 ms, p95=17.829 ms
- Artifacts: `ref-first-light-taa.png`, `ref-first-light-walk.webm` (10 s walk)
- Errors reported: none
