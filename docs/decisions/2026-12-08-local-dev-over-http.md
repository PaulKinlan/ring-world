# Local dev serves over plain HTTP; endpoint reports are tested on previews

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul, 2026-12-08 (decision card: "HTTP only, reports on previews"), against
  the proposal from the collector task to serve local dev over HTTPS

## Context

The collector sets `Reporting-Endpoints` so that Chrome posts crash, deprecation,
intervention and COOP/COEP reports to `/_/reports`. Checked in Chromium 143 (task
`collector`, log `2026-12-08-collector.md`): on `http://127.0.0.1` the page is cross-origin
isolated and `ReportingObserver` sees reports, but Chrome never uploads them to the
endpoint (the Reporting API shows them cycling between Queued and Pending with no
attempt). The same page served over `https://127.0.0.1` with a self-signed certificate
delivers them within a second with `--short-reporting-delay`.

## Decision

Local development serves over plain HTTP. There is no HTTPS mode for the game's dev
server (task `app-shell`) and no certificate to accept. Reports that Chrome only uploads
over HTTPS (crash, deprecation, intervention and COOP/COEP reports sent to
`Reporting-Endpoints`) are tested on Cloudflare preview deploys, which every branch gets
from Workers Builds (task `deploy-pipeline`).

## Consequences

- `ReportingObserver` (the `obs` hub), errors, traces and logs work locally on HTTP, so
  only endpoint-delivered reports, above all crash reports, are missing locally.
- A crash seen locally leaves no report in the local collector. Check on a preview.
- The collector's own automated test of report delivery may keep starting its fixture
  over HTTPS inside the test, since nobody has to click through anything there.
- `deploy-pipeline` documents how to see reports from a preview in `docs/ops/cloudflare.md`.
