# Create Arcward's Cloudflare resources and reuse an existing build token

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (card, option "Yes, reuse a build token")

## Context
Question `docs/questions/2026-12-08-cloudflare-resources-for-deploys.md`, task
`deploy-pipeline`. Workers Builds needs a build token; making a new one through the API
means handling a Cloudflare API token secret.

## Decision
Create, in Paul's account only, through the Cloudflare connector: D1 `arcward_obs` and
`arcward_obs_preview`, Worker `arcward` (placeholder until the first build) and a
Workers Builds connection to `PaulKinlan/ring-world` (production `main`, previews on).
The connection reuses the existing "wordle-like build token". Nothing goes in GitHub.

## Consequences
Two Workers share one build token: deleting or rotating it breaks both builds. Ids are
in `docs/ops/cloudflare.md`.
