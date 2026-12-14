# Inbound email (arcward.app)

Decision: `docs/decisions/2026-12-13-inbound-email-routing.md`.

## How mail flows

1. Cloudflare Email Routing receives mail for `*@arcward.app` (MX `route{1,2,3}.mx.cloudflare.net`).
2. The catch-all rule hands it to the `arcward` Worker's `email()` handler.
3. `apps/collector/src/email/inbound.ts` looks up the address (plus tags removed) in D1
   `arcward_obs.email_routes` and forwards it, or rejects it.
4. Each message adds one row to `email_log` (no bodies, subjects or sender addresses).

## Changing where mail goes

Open https://arcward.app/admin/email. Add an address, change its destination, or remove
it. A new destination must be verified first: Cloudflare dashboard, arcward.app, Email
Routing, Destination addresses, add it, then click the link Cloudflare emails to it.
Send a test message and check the log at the bottom of the page.

Agents can use `GET /admin/api/email` and `POST /admin/api/email` with JSON
`{"address":"name@arcward.app","destination":"you@example.com"}` (or `"destination":null`
to remove) through an Access service token, like the rest of `/admin/api`.

Never commit a destination address to the repo.

## Cutover after the Worker change is deployed (one time)

Done through the Cloudflare connector, recorded in `docs/log/2026-12-13-inbound-email.md`:

1. Confirm production serves `/admin/email` (redirects to Access) and the D1 migration
   `2026-12-13-email-routes.sql` is applied to `arcward_obs`.
2. Insert the current destination for `paul@arcward.app` into `email_routes` (copy it
   from the temporary rule, do not write it in the repo).
3. Set the catch-all rule to action `worker`, value `arcward`, enabled.
4. Delete the temporary literal rule for `paul@arcward.app`.
5. Send a test message and see a `forwarded` row in the log.

## Rolling back

Point the catch-all back to `drop` (or a literal forward rule) in Email Routing. The
Worker handler does nothing unless Email Routing calls it.
