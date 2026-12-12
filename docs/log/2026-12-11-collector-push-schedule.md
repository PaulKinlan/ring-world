# 2026-12-11: collector-push-schedule (#4906)

Tool: Claude Code (Fable 5.2), thread "Build ring notifications". Task file
`docs/tasks/collector-push-schedule.md`, design `docs/design/46-the-ring-keeps-time.md`.

## What was built

Everything is in `apps/collector/src/push/` and one migration.

- `templates.ts`: the twelve sentences, the kinds of place, and the check that a place name
  is shaped like a generated one. `buildPushLine` makes the title, the line, the path a tap
  opens and the tag.
- `validate.ts`: what each route accepts. Any field outside the fixed shape is refused, so
  there is nowhere for free text to arrive. Push endpoints must be on a known push service.
- `store.ts`: the two tables. The six-pending limit is one `INSERT ... SELECT ... WHERE
  count < 6` statement; the three-a-day limit is one `UPDATE ... WHERE` on the subscription.
- `webpush.ts`: VAPID (RFC 8292) and `aes128gcm` message encryption (RFC 8291) with
  WebCrypto. No dependency was added.
- `sender.ts`: `runDuePush`, called from the Worker's new `scheduled` handler.
- `route.ts`: the five routes, each behind the per-subscription and per-address rate
  limits (`RL_WORLD_WRITE_ID` / `RL_WORLD_WRITE_IP`, keys `push:id:` and `push:ip:`).
- `migrations/2026-12-11-push-schedule.sql`: `push_subscriptions`, `push_alerts`.

Outside the task's `owns`, the smallest wiring possible: one branch in `src/router.ts`, the
`scheduled` handler in `src/worker.ts`, two optional fields in `src/env.ts`, the handler's
type in `src/cloudflare-bindings.d.ts`, and `triggers.crons` in `wrangler.jsonc`.

The choices the design left open are in the proposed decision
`docs/decisions/2026-12-11-ring-notifications-as-built.md`.

## Tests

- `push.test.ts` (29): the sentences, the endpoint allow list, subscribe and schedule,
  free text refused fourteen ways, the seventh alert refused, cancel, deleting a
  subscription deletes its alerts, both rate limits consulted on all four write routes and
  a refusal before any database statement, a due alert sent once (also with two runs at
  once), three a day, late alerts dropped, a dropped subscription removed, the idle sweep.
- `webpush.test.ts` (6): a browser's side of RFC 8291 written with `node:crypto` decrypts
  what the Worker encrypts; the VAPID token verifies against the served public key.
- `push.worker.test.ts` (2): the routes in the real Workers runtime with the real
  migration; the key imports in workerd.
- The rate limit coverage for these routes is in `push.test.ts`, not in
  `src/lib/rate-limit-coverage.test.ts`, to stay inside the task's files.

Whole collector suite: 47 files, 367 tests pass (27 s).

## Cloudflare

Pushing the migration creates the two tables in the preview database, merging creates them
in production and turns on the once-a-minute schedule, and sending needs the secret
`PUSH_VAPID_PRIVATE_KEY`. Paul was asked on a card before any of that (2026-12-11 20:53
UTC); the code stayed on the build machine until he answered. He chose "Create all three"
at 2026-12-12 00:13 UTC. Then:

- The signing key was generated inside the Cloudflare connector's sandbox and stored as the
  Worker secret `PUSH_VAPID_PRIVATE_KEY` on `arcward` (00:25 UTC). The private half was never
  printed or seen by the agent. Production kept answering (`/health` 200).
- Main had meanwhile added an hourly schedule (`0 * * * *`) that clears burnt-out signal
  fires (#4927). Both stay: `triggers.crons` is `["* * * * *", "0 * * * *"]` and
  `scheduled()` in `src/worker.ts` tells them apart by `controller.cron`.
- The preview build applies the migration to `arcward_obs_preview`; merging applies it to
  `arcward_obs` and turns on the minute schedule. Previews get neither the secret nor the
  schedule, so the first real notification can only come from production.

## Not done

- **A notification received on a real browser against the preview Worker** (the task's
  definition of done). The cloud test browser has no push service, and previews have no
  schedule. It needs Paul's phone or desktop Chrome once the key is set.
- Encryption was checked against `node:crypto` in Node, not inside workerd. The WebCrypto
  calls are the same; the first real send will confirm it.
- A send that fails with a server error still counts against the day's three.
