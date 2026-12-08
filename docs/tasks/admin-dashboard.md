---
id: admin-dashboard
title: "Admin dashboard and JSON API for telemetry, behind Cloudflare Access"
milestone: M1.5
wave: 6
package: apps/collector
owns:
  - apps/collector/src/routes/admin*.ts
  - apps/collector/src/lib/access*.ts
  - apps/collector/src/admin*.test.ts
  - apps/collector/src/router.ts      # the /admin route case only
  - apps/collector/src/env.ts         # new optional bindings and vars
  - apps/collector/wrangler.jsonc     # Access vars and the preview database binding
  - docs/ops/admin.md
  - AGENTS.md                         # the "Reading production telemetry" section only
  - apps/collector/AGENTS.md          # one line each in Tasks and Run it locally
  - docs/decisions/2026-12-08-admin-behind-cloudflare-access.md
  - tools/logs/**
depends_on: [collector, logs-cli, deploy-pipeline]
critical_path: false
size: M
design: [08-performance-and-observability.md, 32-telemetry-privacy.md]
---

## Goal

Paul asked (2026-12-08) for an admin dashboard showing all the important data (errors,
browser reports and crashes, events, perf, sessions) for production and previews, and
for his agents, including tools outside Claude, to read the same data. It lives in the
`arcward` Worker at `/admin` (a page for people) and `/admin/api/*` (JSON for agents).
Production data must never be public.

## Access (Paul's decision `2026-12-08-admin-behind-cloudflare-access`)

Cloudflare Access protects `arcward.app/admin` and everything under it. People sign in
with Paul's login; agents send an Access service token (`CF-Access-Client-Id` and
`CF-Access-Client-Secret` headers). The Worker also verifies the `Cf-Access-Jwt-Assertion`
header itself (RS256, team certs, `aud`), so the same paths on `workers.dev` or preview
URLs, which Access does not cover, answer 404. In `ENV=dev` (local) the admin is open.

## Consumes

The D1 schema in `apps/collector/migrations/`; `Env` bindings `OBS_DB`, plus a new
optional `OBS_DB_PREVIEW` (the preview database, bound only in production so the
dashboard can show preview data); vars `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`.

## Produces

- `GET /admin`: one HTML page, no build step, reading the JSON API.
- `GET /admin/api`: index of endpoints, parameters and fields (self-describing for agents).
- `GET /admin/api/{summary,errors,reports,events,spans,perf,counts,sessions,sessions/<id>}`
  with `db=prod|preview`, `since` (`15m`, `24h`, `7d` or epoch ms), `limit`, `before`
  (paging) and per-endpoint filters. All read-only, parameterised SQL.
- `pnpm logs --remote [--preview] <cmd>`: the same commands as local, read through the
  API with service token env vars `ARCWARD_ACCESS_CLIENT_ID` and `ARCWARD_ACCESS_CLIENT_SECRET`.
- `docs/ops/admin.md`, and an AGENTS.md section on agent access.

## Definition of done

- Tests: JWT verification (good token, wrong aud, expired, bad signature, missing);
  admin 404 without a valid token in prod; open in dev; every API endpoint against a
  seeded local database.
- `pnpm check` passes.
- After merge: Paul can open `https://arcward.app/admin`, and an agent with a service
  token can `curl` `/admin/api/errors`.

## Out of scope

Production perf from Analytics Engine (needs a read-only API token as a Worker secret;
a follow-up task). Writing or deleting data. Source-mapped stacks (task `sourcemaps`).
