# Ring notifications: what the server takes, sends and refuses

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul, 2026-12-12 09:13 UTC, on a card in the thread "Build ring notifications" (option "Accept as built"); proposed by Claude Code (Fable 5.2) while building `collector-push-schedule` (#4906) and `web-ring-alerts` (#4907)

## Context

Design 46 says the server keeps a push subscription, a time and a line of text made from
generated names, with limits of 6 pending and 3 a day. It does not say how a browser proves
a subscription is its own, what exactly a "generated name" is, how late an alert may be,
or what happens to a place the player named themselves.

## Decision

- **Routes** are under `/_/push/` with the collector's other write routes (the task file
  said `/push/`): `GET key`, `POST subscribe`, `POST schedule`, `DELETE schedule/:id`,
  `DELETE subscription`.
- **Who may change a subscription:** whoever sends its endpoint and its 16 byte secret,
  which only that browser and our table hold. There is no player identity in this.
- **Only known push services.** An endpoint must be `https` on a Google, Mozilla, Microsoft
  or Apple push host. The Worker is never a way to make requests to an arbitrary host.
- **No text is accepted.** A request names one of twelve templates, a ring name exactly as
  addresses carry it, and a place: a kind (`camp`, `cairn`, `pin`, `spot`, `ring`) or
  `named` with a name shaped like a generated feature name (one to four words of plain
  letters, 28 characters). Any other field is refused. The page sends a name only for the
  ring's own landmarks; a cairn, pin or spot the player labelled goes as "your cairn", and
  the label never leaves the browser.
- **Sent at most once.** The once-a-minute run deletes an alert before sending it. A send
  that fails is not retried. An alert more than 30 minutes late is dropped unsent.
- **Limits:** 6 pending per subscription (refused with 409), 3 sends per UTC day (the rest
  are dropped unsent), a time between 30 seconds and 7 days ahead, 20 sends per run.
- **Clean-up:** a push service answering 404 or 410 deletes the subscription and its
  alerts; a subscription not seen for 60 days with no alerts is swept.
- **On the page:** a notification arrives 10 minutes before an event. In quiet hours
  (22:00 to 08:00 on the player's clock, changeable) an alert for a place is dropped and a
  season turn moves to the end of quiet hours. Notifications are offered only on a ring
  that keeps real time (`ring-real-time`).
- **The signing key** is one Worker secret, `PUSH_VAPID_PRIVATE_KEY`, a P-256 private key
  as JWK text, made on Cloudflare and never shown. The public key is derived from it and
  served at `/_/push/key`. Push services are given `https://arcward.app` as the contact,
  not a person's address.

## Consequences

- Without the secret nothing is sent, `/_/push/key` answers 503 and the page says
  notifications are not set up. Previews have no schedule, so a preview never sends.
- The 3 a day is counted on the UTC day on the server and on the player's calendar day on
  the page; near midnight the two can differ by one alert.
- Changing the signing key makes every stored subscription useless; browsers subscribe
  again on the next "Notify me".
- A ring whose name is not plain letters still works: the title is the name as typed.
