# Should the admin dashboard get a read-only Cloudflare token to query Analytics Engine?

- Status: answered (see `docs/decisions/2026-12-09-analytics-engine-no-token-for-now.md`)
- Asked: 2026-12-08 by [claude planning], for task collector-analytics-engine (#183)
- Blocks: nothing. The Analytics Engine route ships dormant and the existing fallback stays.

## Context
Production frame histograms are written to Workers Analytics Engine. Reading them back from
the admin Worker uses the Analytics Engine SQL API, which needs an account API token stored
as a Worker secret. Paul said on 2026-12-08 (02:00 UTC) that Cloudflare is set up without
token secrets, through the Git integration and the Cloudflare connector.

## Options
a) No token (Recommended for now). The route stays dormant; production frame data is read
   by agents through the Cloudflare connector when needed.
b) Paul adds a read-only token (`Account Analytics: Read`) as a Worker secret, and
   `/admin/api/frames` shows live production histograms.

## Recommendation
Option (a) until the dashboard's lack of live production histograms is a real obstacle.
