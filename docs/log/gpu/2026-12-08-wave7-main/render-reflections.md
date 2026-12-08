## render-reflections GPU check

- When: 2026-12-08T19:44:18.342Z
- Browser: 159.0.8154.6 (headless=true)
- Adapter: apple metal-3
- Platform: darwin arm64

### Screenshots (1920x1080)

- `ref-first-light-off.jpg`
- `ref-first-light-on.jpg`
- `ref-first-light-probe.jpg`
- `ref-first-light-split.jpg`
- `into-the-star-on.jpg`
- `flat-mirror-on.jpg`
- `wet-shore-on.jpg`

### Reflections pass GPU time

| Tier | Budget ms | fps | count | p50 ms | p95 ms | p99 ms | max ms | probe rebuilds delta |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| laptop (1920x1080, 1/2 res) | 0.20 | 59.9 | 31 | 0.837 | 0.962 | 1.004 | 1.004 | 0 |
| hero (2560x1440, full res) | 0.50 | 59.9 | 30 | 2.961 | 7.032 | 7.080 | 7.080 | 0 |
| hero wet-shore (2560x1440) | 0.50 | 59.9 | 30 | 13.336 | 20.096 | 20.501 | 20.501 | 0 |

- Errors reported: none

