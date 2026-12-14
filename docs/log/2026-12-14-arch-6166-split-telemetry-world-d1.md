# 2026-12-14 — `#6166` (`arch-6166-split-telemetry-world-d1`)

- **Issue:** `#6166` (`cost: raw telemetry shares the arcward_obs D1 database with shared-world data; 10 GB cap is reached at ~20x traffic`)
- **Goal:** Separate raw telemetry (`spans`, `events`, `hists`, `counts`, `reports`, `errors`, `perf_runs`, `email_routes`, etc.) from gameplay / shared-world / moderation D1 writes (`WORLD_DB` vs `OBS_DB` / optional `TELEMETRY_DB`), preserve safe single-DB fallback (`WORLD_DB ?? OBS_DB`), tune raw telemetry retention (`spans` shorter than 30 days) & purge throughput, surface DB size warnings in `/admin/api`, and document the 2-step Cloudflare D1 cutover (`docs/ops/`).

## Session Log

- Claimed `#6166` on branch `antigravity/arch-6166-split-telemetry-world-d1` from `origin/main` (`1527c2b9`).
- Audited `apps/collector/src` for `OBS_DB` vs `WORLD_DB` routing, retention (`src/lib/telemetry-retention.ts`), and `/admin/api` summary warnings.
