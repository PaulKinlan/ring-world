---
id: collector
title: "Cloudflare Worker that serves the game and collects telemetry"
milestone: M1
wave: 1
package: apps/collector
owns:
  - apps/collector/**
depends_on: [repo-scaffold, core-contracts]
critical_path: false
size: M
design: [08-performance-and-observability.md, 14-threads-and-workers.md, 05-architecture.md]
---

## Goal

The Worker of plan section 10: serves the built game with the isolation and reporting
headers on every response, and stores browser reports and `obs` batches. The same code
runs locally (D1 as local SQLite) and on Cloudflare.

## Consumes

`ObsBatch` from `core`. The built web app from `apps/web` (static assets directory).

## Produces

- `wrangler.jsonc`: `assets` with `directory` pointing at the web build,
  `run_worker_first: true`, `not_found_handling: "single-page-application"` (check the
  exact option name against current docs); D1 binding `OBS_DB`; Analytics Engine
  binding `OBS_AE`; vars `ISOLATION_MODE` (`enforce` | `report-only`), `ENV`
  (`dev` | `preview` | `prod`). Placeholder ids until `deploy-pipeline` fills them.
- `src/index.ts`: router. `src/headers.ts`: one function that adds the headers of plan
  section 10 to any response. `src/routes/reports.ts`, `src/routes/obs.ts`,
  `src/routes/health.ts`, `src/routes/dev-recent.ts` (dev only: an HTML list of recent
  errors, crashes and slow frames).
- `migrations/2026-12-xx-initial.sql`: tables `reports(id, received_at, type, url,
  user_agent_class, body_json, build, session)`, `errors(id, fingerprint, first_seen,
  last_seen, count, message, stack, build, gen, address, gpu)`, `events(...)`,
  `spans(id, session, thread, name, t0, dur, build, address)`, `hists(...)` and
  `counts(...)` (these three dev and preview only; production sends `hist` and `count`
  to Analytics Engine). Indexes on `received_at`, `fingerprint`, `(session, t0)`.
- Validation and limits: 64 KB per request, schema check on `ObsBatch`, per-session rate
  limit, no IP addresses stored, user agent reduced to browser and major version.
- In `prod`, `hist` and `count` records go to Analytics Engine, with the record kind as
  the first blob (`blobs`: kind, name, thread, build, gpu class, ring class). `hist`
  doubles: p50, p95, p99, max, count. `count` doubles: value. Errors, events, reports and
  sampled spans go to D1.
- Telemetry opt-out (plan section 10; decision P3 in `docs/design/32`): with cookie
  `arcward_telemetry=off`, or a `Sec-GPC: 1` request header, omit
  `Reporting-Endpoints`, `Document-Policy` and every `report-to` parameter, and drop
  incoming reports and batches that carry the cookie.

## Steps

1. Tests with the Workers Vitest integration (`@cloudflare/vitest-pool-workers`, add as
   a dependency in its own PR if the scaffold missed it): every response has all
   headers, including assets and 404s; `/r/anything/deep` serves `index.html`; reports
   payloads (samples of crash, deprecation, intervention, COEP violation; take real
   shapes from the Reporting API spec) are stored; malformed and oversized bodies are
   rejected; fingerprints group the same error.
2. Implement.
3. Manual check with the fixture page, written in the log: run locally, open it in
   Chrome, trigger a deprecation and see it in the local D1. Test the opt-out cookie.

## Definition of done

Tests pass; headers verified with `curl -I`; using a standalone fixture page in
`apps/collector/fixtures/` (served by the Worker in local dev), Chrome reports
`crossOriginIsolated === true` and a deprecation report lands in local D1. Running the
real game through it is `app-shell`'s job.

## Out of scope

Source map resolution (`sourcemaps`), deploys (`deploy-pipeline`), the CLI (`logs-cli`).
