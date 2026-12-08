# 2026-12-08: real GPU check — `render-ground-cover`

- **Commit:** `688d092339b6`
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
| gpu.groundcover (low, 30m @ 1920x1080) | 71 | 0.790 | 0.868 | 0.895 | 0.941 |
| gpu.groundcover (high, 60m @ 1920x1080) | 72 | 1.235 | 1.365 | 1.386 | 1.386 |
| gpu.groundcover (low, 30m @ 1280x720) | 86 | 0.464 | 0.532 | 0.542 | 0.542 |
| gpu.groundcover (high, 60m @ 1280x720) | 72 | 0.733 | 0.808 | 0.826 | 0.826 |
| gpu.terrain (low, ref @ 1920x1080) | 71 | 1.860 | 2.028 | 2.036 | 2.036 |
| gpu.sky (low, ref @ 1920x1080) | 71 | 1.051 | 1.178 | 1.220 | 1.244 |
| gpu.atmosphere (low, ref @ 1920x1080) | 71 | 1.327 | 1.487 | 1.537 | 1.537 |
| render.frame (CPU, low @ 1920x1080) | 285 | 0.404 | 0.652 | 0.957 | 2.635 |

- **Budget check (1280x720 low quality <= 1.00 ms):** PASS
- **Native 1920x1080 low quality note:** PASS
- **Speed > 50 m/s cutoff:** PASS (speed=75.1 m/s, cells=0)
- **Walk video (30s @ 1280x720):** docs/log/gpu/2026-12-08-render-ground-cover/groundcover-walk.webm
- **Errors:** 0
