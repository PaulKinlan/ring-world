# Local dev serves over HTTPS so browser reports are delivered

- Status: proposed
- Date: 2026-12-08
- Decided by: Claude (Opus 5.5), collector task; for Paul to accept

## Context

The collector sets `Reporting-Endpoints` so that Chrome posts crash, deprecation,
intervention and COOP/COEP reports to `/_/reports`. Checked in Chromium 143 (task
`collector`, log `2026-12-08-collector.md`): on `http://127.0.0.1` the page is cross-origin
isolated and `ReportingObserver` sees reports, but Chrome never uploads them to the
endpoint (the Reporting API shows them cycling between Queued and Pending with no
attempt). The same page served over `https://127.0.0.1` with a self-signed certificate
delivers them within a second with `--short-reporting-delay`.

## Decision

Local development that needs browser reports serves over HTTPS. The collector's
`pnpm --filter @arcward/collector dev:fixture` uses `wrangler dev --local-protocol https`;
the game's dev server (task `app-shell`, Vite with the Cloudflare plugin) should do the
same (`server.https`, or the plugin's equivalent). Browser tests that check report
delivery launch Chromium with `--ignore-certificate-errors --short-reporting-delay`.

## Consequences

- Developers accept a self-signed certificate warning once per browser profile.
- `ReportingObserver` (the `obs` hub) works on plain HTTP too, so only the
  endpoint-delivered reports (above all crash reports, which only the endpoint gets)
  need HTTPS.
