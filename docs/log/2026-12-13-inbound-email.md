# 2026-12-13 Inbound email for arcward.app

Claude (Opus 5.5), project thread "Set up inbound email for arcward.app".

## What I did

- Checked the zone: Email Routing unconfigured, no MX or TXT records, so nothing could
  break. One destination address was already verified in Paul's account.
- Turned on Email Routing through the Cloudflare connector: Cloudflare added the MX,
  SPF and DKIM records. Added a temporary literal rule forwarding paul@arcward.app to
  Paul's verified address, so mail works before this change ships. The catch-all stays
  disabled (drop) for now.
- Built the configurable route: `email()` handler (`src/email/inbound.ts`), D1 migration
  `2026-12-13-email-routes.sql`, `/admin/email` page and `/admin/api/email`
  (`src/routes/admin-email.ts`), link in the /admin header, ops guide `docs/ops/email.md`,
  decision `2026-12-13-inbound-email-routing` (proposed).

## Checked

- `pnpm vitest run src/email src/routes/admin-page.test.ts src/admin-access.test.ts
  src/admin-worker.test.ts`: all pass, including the real-runtime test that applies the
  migration and stores a route.
- `tsc --noEmit` for apps/collector: clean.

## Left to do

- After deploy: the cutover in `docs/ops/email.md` (catch-all to the Worker, seed the D1
  row, delete the temporary rule, send a test).
