---
id: deploy-pipeline
title: "Cloudflare previews per PR and production from main"
milestone: M1
wave: 3
package: .github/workflows (deploy files) and apps/collector/wrangler.jsonc ids
owns:
  - .github/workflows/deploy-preview.yml
  - .github/workflows/main.yml
  - docs/ops/cloudflare.md
depends_on: [collector, repo-scaffold, app-shell]
critical_path: false
size: S
design: [05-architecture.md, 08-performance-and-observability.md]
---

## Goal

Every PR gets a working preview URL with observability on; `main` deploys to
production. Needs Paul's one-time account step first (plan section 12).

## Consumes

`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets (Paul).

## Produces

- D1 databases `arcward_obs` (production) and `arcward_obs_preview` (previews) and the
  Analytics Engine dataset created with Wrangler; preview deployments bind the preview
  database (a Wrangler environment). Ids written into `apps/collector/wrangler.jsonc` (a one-line change agreed with the
  `collector` owner, done after it merges).
- `deploy-preview.yml`: build `apps/web`, apply the PR's migrations to the preview
  database only, `wrangler versions upload`
  with a preview alias per branch, post the URL on the PR.
- `main.yml`: production migrations then `wrangler deploy`, only on merge to `main`.
  No workflow but this one touches the production database.
- `docs/ops/cloudflare.md`: what exists, how to roll back, how to switch isolation
  headers between report-only and enforce.

## Steps

1. Ask Paul (through the thread) to add the secrets if they are missing; do not create
   resources in any account other than the one the token belongs to.
2. Workflows; verify with a test PR that the preview page is cross-origin isolated and
   that a report reaches the preview database.

## Definition of done

A PR shows a preview link; opening it gives `crossOriginIsolated === true`; an error
thrown on purpose appears in the preview database; after merge, the same in production.

## Out of scope

Custom domain, R2 assets, Durable Objects (later).
