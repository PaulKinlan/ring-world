# Keep Analytics Engine admin read route dormant without a token secret for now

- Status: accepted
- Date: 2026-12-09
- Decided by: Paul (answering `docs/questions/2026-12-08-analytics-engine-read-token.md`)

## Decision
Do **not** add an `Account Analytics: Read` Worker secret for now; keep `/admin/api/frames` dormant and query production Analytics Engine metrics through the Cloudflare connector when needed.
