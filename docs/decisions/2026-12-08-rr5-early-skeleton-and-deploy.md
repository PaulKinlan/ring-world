# Build and deploy a thin end-to-end skeleton in wave 2

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (card RR5)

## Context
Question `docs/questions/2026-12-08-rr5-early-skeleton-and-deploy.md`, from finding 5 of
`docs/reviews/2026-12-08-agent-readiness-review.md`.

## Decision
One small new task, right after `app-shell`, `render-core` and `sim-core`, joins the real page, real workers, real transport and snapshots, with the debug grid moving under real input, and deploys it to a Cloudflare preview. `deploy-pipeline` moves to wave 2 with it. From then on every task's definition of done includes "switched on in the skeleton behind a flag", and `m1-integration` shrinks to removing flags. `render-sky` is marked critical path.

## Consequences
Paul's Cloudflare account step (plan section 12: API token and account id as repository secrets) is needed now instead of in wave 3. The planning thread writes the new task file and issue and amends the waves in the plan. Cross-origin isolation, bindings and secrets are proven on Cloudflare early.
