# GitHub Pages as an additional static deployment

- Status: proposed
- Date: 2026-12-09
- Decided by: Claude Code (claude-sonnet-5-5), at Joe Mearman's request; awaiting Paul

## Context

Decision `0006-cloudflare-hosting` makes Cloudflare the host. Forks and the upstream repository also want a playable copy without a Cloudflare account. GitHub Pages serves static files only, under `/<repository>/`, with no response headers and no Worker.

## Decision

Provide an `apps/web/dev/build-pages.ts` helper (paired with an `ARCWARD_TELEMETRY=off` build flag) that produces a standalone static Vite build with a sub-path base derived from `GITHUB_REPOSITORY` or `PAGES_BASE`, rebased `manifest.webmanifest`, `.nojekyll`, and a `404.html` copy of `index.html` for deep links. Cloudflare stays the production host and is not changed; repository-specific CI publish workflows remain optional in forks.

## Consequences

- What the Pages copy cannot do (isolation, telemetry, admin routes, previews) is listed once, in `docs/ops/github-pages.md`.
- Deep links load through Pages' `404.html`, with a 404 document status.
- New code that parses the page path or builds a link from an address must use `stripBase`, `withBase` or `addressPath` (`apps/web/src/base-path.ts`).
