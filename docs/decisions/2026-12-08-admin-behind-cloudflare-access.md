# Admin dashboard and agent API behind Cloudflare Access

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (multiple-choice card in the "Build an admin dashboard for game data" thread, 03:35 UTC)

## Context

Paul wants an admin dashboard for errors, reports, logs, perf and sessions, and wants
his agents (Claude threads and outside tools such as Antigravity) to read the same data.
Telemetry is not public. GitHub holds no Cloudflare secrets (decision
`2026-12-08-rr5-early-skeleton-and-deploy`). Paul already protects `/admin` on his other
sites with Cloudflare Access.

Options offered: (A) Cloudflare Access, his login for people and service tokens for
agents; (B) a bearer key held as a Worker secret; (C) no web dashboard, agents query D1
with their own Cloudflare sign-in.

## Decision

(A). An Access application covers `arcward.app/admin` and everything below it. Paul's
reusable "Email admin" policy lets him in; a non-identity policy "arcward agents
(service tokens)" lets in the listed service tokens. The Worker also verifies the
`Cf-Access-Jwt-Assertion` JWT (signature against the team's certs, `aud`, expiry), so the
same paths on `workers.dev` and preview URLs, which Access does not cover, answer 404.

## Consequences

- Each agent can have its own service token, revoked on its own, made in the Zero Trust
  dashboard. No secret passes through GitHub or a chat.
- The Access team domain and the application's `aud` tag are plain vars in
  `wrangler.jsonc` (they are not secrets).
- The admin exists only in production and local dev; previews do not serve it, but the
  production dashboard reads the preview database too.
