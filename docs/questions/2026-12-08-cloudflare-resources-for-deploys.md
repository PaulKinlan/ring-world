# May the deploy pipeline create these Cloudflare resources in Paul's account?

- Status: answered (see ../decisions/2026-12-08-cloudflare-deploy-resources.md)
- Asked: 2026-12-08 by Claude Code (Claude Opus 5.5), for task `deploy-pipeline` (issue #29)
- Blocks: the Cloudflare side of `deploy-pipeline` (nothing is created until answered)

## Context
Task `docs/tasks/deploy-pipeline.md` sets up Cloudflare Workers Builds so that `main`
deploys production and every branch gets a Worker Preview, with no token in GitHub.
Creating Cloudflare resources is outward-facing, so the exact list is asked first.
Checked through the connector on 2026-12-08: the account is "Paul.kinlan@gmail.com's
Account" (`6f9efce6…`), there is no Worker or database named `arcward*` yet, and
Cloudflare's GitHub app can read `PaulKinlan/ring-world`.

Workers Builds needs a *build token* (a Cloudflare API token that Cloudflare keeps and
uses to deploy). Making a new one through the API means handling a token secret; the
dashboard makes one by itself when a repository is connected there. Three build tokens
already exist in the account (made by the dashboard for other Workers).

What would be created, in Paul's account only:
1. D1 database `arcward_obs` (production telemetry).
2. D1 database `arcward_obs_preview` (all branch previews share it).
3. Worker `arcward`, first as a one-line placeholder page, so Builds has a Worker to
   attach to (served at `arcward.kinlan-test.workers.dev` until the first real build).
4. A Workers Builds connection for `arcward` to `PaulKinlan/ring-world`: production
   branch `main`, previews on, root `/apps/collector`, docs-only pushes skipped, build
   variable `SKIP_DEPENDENCY_INSTALL=1`. No secret anywhere in GitHub.

Analytics Engine datasets `arcward_obs` and `arcward_obs_preview` create themselves on
first write. Nothing existing is changed.

## Options
a) Yes, and reuse an existing build token: Claude creates 1 to 4 through the connector,
   using the existing "wordle-like build token". No new token is made.
b) Yes, but Paul connects Builds: Claude creates 1 to 3; Paul presses Connect under the
   Worker's Settings > Builds (the dashboard makes its own token) and Claude then sets
   the commands and paths.
c) Not yet: nothing is created.

## Recommendation
a). It needs nothing from Paul and handles no secret. The cost is that two Workers share
one build token, so deleting that token later breaks both builds (recorded in
`docs/ops/cloudflare.md`).
