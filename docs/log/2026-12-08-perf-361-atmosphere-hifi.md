# 2026-12-08 — Perf investigation & pass optimization for `render/atmosphere-hifi` (`#361`)

- **Tool / model:** Antigravity (`auto`)
- **Branch:** `antigravity/perf-361-atmosphere-hifi` (off `98527a3`)
- **Issue:** `#361` — `render/atmosphere-hifi: hero tier atmosphere GPU time is over its 1.1 ms budget on Apple Metal 3 (1.53 ms p50); laptop tier is marginal on p95`
- **Status:** Draft lock commit — controlled Metal 3 A/B profiling and shader optimizations in progress (final numbers and regenerated GPU check report will follow in the next commit before marking ready).
