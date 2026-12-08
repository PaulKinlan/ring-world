---
id: deploy-pipeline
title: Cloudflare previews per PR and production from main
milestone: M1
wave: 2
package: .github/workflows (deploy files) and apps/collector/wrangler.jsonc ids
owns:
  - .github/workflows/deploy-preview.yml
  - .github/workflows/main.yml
  - docs/ops/cloudflare.md
depends_on: [collector, repo-scaffold]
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

- D1 database `arcward_obs` and Analytics Engine dataset created with Wrangler; ids
  written into `apps/collector/wrangler.jsonc` (a one-line change agreed with the
  `collector` owner, done after it merges).
- `deploy-preview.yml`: build `apps/web`, apply D1 migrations, `wrangler versions upload`
  with a preview alias per branch, post the URL on the PR.
- `main.yml`: migrations then `wrangler deploy` on merge.
- `docs/ops/cloudflare.md`: what exists, how to roll back, how to switch isolation
  headers between report-only and enforce.

## Steps

1. Ask Paul (through the thread) to add the secrets if they are missing; do not create
   resources in any account other than the one the token belongs to.
2. Workflows; verify with a test PR that the preview page is cross-origin isolated and
   that a report reaches production D1.

## Definition of done

A PR shows a preview link; opening it gives `crossOriginIsolated === true`; an error
thrown on purpose appears in D1.

## Out of scope

Custom domain, R2 assets, Durable Objects (later).
