# Session log — Chrome Capabilities telemetry in `/admin/api` and `/admin`

**Tool / model:** `[antigravity gemini-pro]`  
**Date:** 2026-12-11  
**Branch:** `antigravity/feat-admin-chrome-caps-telemetry`  
**Refs:** #4797, #4858 (and PRs #5016, #4804, #4988, #5011)

## Goal

Surface the four Chrome Capabilities telemetry signals in `/admin/api` and the `/admin` dashboard:

1. `storage.persist()` grant rates (`storage.persist` event + `storage.persist.*` count metrics)
2. `navigator.cpuPerformance` capability tiers (`client.cpu_performance` event)
3. Compute Pressure states and transitions (`web.pressure.state` gauge, `web.pressure.transitions` count, `web.pressure.start` / `web.pressure.change` events)
4. WebGPU compatibility-mode probes (`web.gpu.compat` event, `web.gpu.compat_only` count, and rescuable share over `render.fatal` with `no-adapter` / `device-create` categories)

## What changed

- `apps/collector/src/lib/chrome-caps.ts`: added pure aggregation helper `summarizeChromeCapabilities` and live D1 + Workers Analytics Engine query `queryChromeCapabilities`. Safely handles malformed JSON, strips control characters, drops forbidden prototype keys (`__proto__`, `constructor`, `prototype`), avoids double-counting D1 event rows against Analytics Engine / D1 count metrics via `max(metric, event)` per signal, and bypasses AE when filtered to a single `?session=` (since AE blobs omit session IDs).
- `apps/collector/src/lib/analytics-sql.ts`: added `buildCapabilityCountsSql` and `queryAnalyticsCapabilityCounts` for `_sample_interval`-weighted aggregation of `storage.persist.*`, `web.pressure.*`, and `web.gpu.compat_only` grouped by `(name, bucketValue)`.
- `apps/collector/src/routes/admin-api.ts`: added `GET /admin/api/capabilities` (`?db=`, `?since=`, `?build=`, `?session=`, `?limit=`), embedded `capabilities` inside `GET /admin/api/summary`, documented `/admin/api/capabilities` in `API_INDEX`, and forwarded `fetchFn` cleanly into both handlers.
- `apps/collector/src/routes/admin-page.ts`: added a `Chrome capabilities` summary card group on `#summary` and a dedicated `#capabilities` (`Capabilities`) tab rendering all four sections, transition/category/vendor/adapter breakdowns, raw capability event shortcuts (`#events?q=...`), and recent events using safe DOM creation (`el` / `table`, zero `innerHTML`).
- `docs/ops/admin.md`: documented `/admin/api/capabilities`, `/admin#capabilities`, `summary.capabilities`, and production Analytics Engine capability query routing.
- Tests: added `apps/collector/src/lib/chrome-caps.test.ts` and expanded `apps/collector/src/lib/analytics-sql.test.ts`, `apps/collector/src/routes/admin-page.test.ts`, and `apps/collector/src/admin-worker.test.ts`.

## Verification

- Pending final `pnpm check` after all edits complete.
