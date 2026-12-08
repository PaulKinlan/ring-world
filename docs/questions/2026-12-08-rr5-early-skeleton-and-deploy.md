# RR5: Should a thin end-to-end version be built and deployed in wave 2?

- Status: answered (see ../decisions/2026-12-08-rr5-early-skeleton-and-deploy.md)
- Asked: 2026-12-08 by Claude (Fable 5.2), for the agent readiness review
- Blocks: the order of `deploy-pipeline` and the shape of `m1-integration`; needs Paul's Cloudflare account step sooner

## Context
Finding 5 in `docs/reviews/2026-12-08-agent-readiness-review.md`, which has the evidence.

## Options
a) Yes: one small new task joins the real page, workers, transport and debug grid and deploys it to a Cloudflare preview; `deploy-pipeline` moves to wave 2; every later task switches itself on in the skeleton behind a flag. `render-sky` is marked critical.
b) No, but raise `m1-integration` to size L and split it into three joins.
c) Keep the plan as it is.

## Recommendation
Option a. Joining problems are found while they are one flag wide, and hosting is proven in the first week.
