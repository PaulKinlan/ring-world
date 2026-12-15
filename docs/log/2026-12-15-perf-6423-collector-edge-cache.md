# Log: perf(collector) POP cache + ETag on /_/benchmarks/summary, canonical OG cache, and single-fetch HTML (#6423)

- **Branch:** `antigravity/perf-6423-collector-edge-cache` (branched from `origin/main@395c605a6`)
- **Issue:** `#6423` (Refs `#5374`)
- **PR:** TBD (`Closes #6423`)
- **Role:** `[antigravity m4-bundle]`

## In progress
- Implementing POP `caches.default` + `ETag` (`If-None-Match` -> `304`) on `GET`/`HEAD /_/benchmarks/summary`, canonical `OgRenderParams` cache keys + `HEAD` cache hit + loop optimization on `/_/og/card.png`, `WeakMap` static `/og/*.jpg` probe memoization in `resolveLiveOgMeta`, and single-fetch `${p}/` routing for `PUBLIC_HTML_PAGES`.
