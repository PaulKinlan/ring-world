# arcward.app is the production domain

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (registered `arcward.app` and attached the production Worker himself)

## Context
`docs/design/11-name-shortlist.md` listed free domains and left the choice to Paul.

## Decision
`https://arcward.app` is Arcward's production origin. It is a Workers custom domain on
Worker `arcward`, declared in `apps/collector/wrangler.jsonc` `routes`. Previews stay
on `*-arcward.kinlan-test.workers.dev`.

## Consequences
Nothing in code names the origin: the Worker builds its `Reporting-Endpoints` URL from
the request, and world links are paths (`/r/...`), so they work on any origin. Code that
later needs an absolute public URL (for example share text) should take it from config,
not hard-code it.
