# Inbound email for arcward.app through Email Routing and the arcward Worker

- Status: proposed
- Date: 2026-12-13
- Decided by: Paul asked for it (operator address paul@arcward.app, "also set up inbound
  email and let me configure where it goes in the admin interface"); approach chosen by
  Claude (Opus 5.5), project thread "Set up inbound email for arcward.app".

## Context

The privacy and terms pages name paul@arcward.app as the operator contact, so the address
must receive mail. Paul wants to change where it goes from /admin, not from the
Cloudflare dashboard. The zone had no MX records, so turning on mail could not break
anything that already worked.

## Decision

- Cloudflare Email Routing is on for arcward.app (MX, SPF and DKIM records added by
  Cloudflare on 2026-12-13 through the Cloudflare connector).
- The catch-all rule sends every address to the `arcward` Worker. Its `email()` handler
  (`apps/collector/src/email/inbound.ts`) looks the address up in D1 `email_routes` and
  forwards, or rejects with "No such mailbox". Plus tags fold onto the base address
  (`paul+x@` goes to `paul@`). It never returns without forwarding or rejecting, so mail
  is never dropped silently.
- `/admin/email` (behind Cloudflare Access) lists, adds, changes and removes addresses.
  Writes are JSON only. The delivery log keeps the newest 200 rows: time, address,
  sender domain, size, outcome. No bodies, subjects or sender addresses are stored.
- Destination addresses live only in D1, never in the repo. Cloudflare forwards only to
  destinations verified in Email Routing; the admin page links there and a forward to an
  unverified address shows as `failed` and is rejected back to the sender.
- No Cloudflare API token in the Worker: it does not list or verify destinations itself.

## Consequences

- Adding a mailbox needs no deploy and no Cloudflare change.
- A new destination needs one click in Cloudflare's verification email first.
- Until this change is deployed, a temporary direct Email Routing rule forwards
  paul@arcward.app; the cutover steps are in `docs/ops/email.md`.
