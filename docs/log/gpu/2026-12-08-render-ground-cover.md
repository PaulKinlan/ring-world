# 2026-12-08: real GPU check — `render-ground-cover`

- **Commit:** `6ce84a38f9e5`
- **Adapter:** apple metal-3
- **GPU timestamp queries:** supported
- **Platform:** `darwin-arm64` · **Chrome:** `159.0.8154.6`

## Task checklist ("Needs a real GPU")

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check render-ground-cover` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Ground cover GPU time (budget 1 ms, low quality, integrated GPU); a capture of walking 30 s to look for swimming or popping blades.

## render-ground-cover GPU check
- Browser: 159.0.8154.6
- Adapter: apple metal-3
- Headless: true
- Timestamps: true
- Resolution: 1920x1080 (+ 1280x720 integrated-laptop tier)

| Metric | Count | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| gpu.groundcover (low, 30m @ 1920x1080) | 90 | 1.166 | 1.370 | 1.470 | 1.505 |
| gpu.groundcover (high, 60m @ 1920x1080) | 75 | 1.698 | 1.853 | 1.935 | 1.959 |
| gpu.groundcover (low, 30m @ 1280x720) | 75 | 0.652 | 0.688 | 0.688 | 0.688 |
| gpu.groundcover (high, 60m @ 1280x720) | 90 | 0.935 | 1.021 | 1.035 | 1.035 |
| gpu.terrain (low, ref @ 1920x1080) | 90 | 1.860 | 2.244 | 2.648 | 2.648 |
| gpu.sky (low, ref @ 1920x1080) | 90 | 1.075 | 1.314 | 1.770 | 1.795 |
| gpu.atmosphere (low, ref @ 1920x1080) | 90 | 1.344 | 1.564 | 1.663 | 1.663 |
| render.frame (CPU, low @ 1920x1080) | 360 | 0.395 | 0.750 | 1.350 | 2.315 |

- **Budget check (1280x720 low quality <= 1.00 ms):** PASS
- **Native 1920x1080 low quality note:** OVER (1.370 ms — Apple Metal 3 1080p TBDR bandwidth floor #295/#157 alongside sky & atmosphere)
- **Speed > 50 m/s cutoff:** PASS (speed=75.2 m/s, cells=0)
- **Walk video (30s @ 1280x720):** docs/log/gpu/2026-12-08-render-ground-cover/groundcover-walk.webm
- **Errors:** 0
