# 2026-12-11: web-ring-alerts (#4907)

Tool: Claude Code (Fable 5.2), thread "Build ring notifications". Task file
`docs/tasks/web-ring-alerts.md`, design `docs/design/46-the-ring-keeps-time.md` ("As built:
notifications"), server side `collector-push-schedule` (#4906).

## What was built

`apps/web/src/ring-alerts/`:

- `model.ts` (pure): which alerts to ask for. Ten minutes before each event, on a whole
  minute; kinds that are off, events under way and events too close or more than a week off
  are skipped; quiet hours drop an alert for a place and move a season turn to their end; at
  most three for one day of the player's calendar and six in all. `reconcile` compares the
  plan with what the server holds: keep, cancel, add. Other rings' alerts are left alone and
  count against the six.
- `boot.ts`: the opt-in flow. `Notification.requestPermission` is called in exactly one
  place, inside "Notify me" (or a checkbox in the section). Scheduling is one job at a time.
  `turnAllOff` clears this browser first, then deletes the subscription on the server and in
  the browser.
- `client.ts`: the five server routes. `platform.ts`: permission, the push subscription, the
  badge and the install prompt behind one interface, so the flow is tested without a browser.
- `section.ts`: the "Notifications" section (kinds, quiet hours, "Turn all off", "Install
  Arcward").
- `store.ts`: `arcward.ring-alerts.v1`, registered in the save registry as a `device` store.

Outside the task's `owns`, all in `apps/web`:

- `src/sw.ts`: `push` and `notificationclick` handlers. The task file allows a small change
  to the service worker when it has no extension point; it has none, and it must stay one
  file with no imports, so the handlers are in it. A message that is not exactly the
  server's shape shows a fixed line; a tap can only open `/` or `/r/<ring>` on this site.
- `src/upcoming/` (task #4905, merged): `UpcomingLine` gains `detail` and `source`; the
  panel gains the "Notify me" button and `addSection`; `attachUpcoming` takes an `alerts`
  option. With no `alerts` the panel is exactly as before.
- `src/flags/web-upcoming-panel.ts`: creates the alerts and passes them in. Same flag,
  `ring-alerts`, still off by default.
- `src/save-registry/stores.ts`: one entry.

## What leaves the browser

A push subscription (the browser's own, from its push service), a time, a template id, the
ring's name and a kind of place. A name is sent only for the ring's own landmarks. The label
on a cairn, pin or spot is never sent: the notification says "your cairn".

## Tests

- `model.test.ts` (12), `boot.test.ts` (15), `sw-push.test.ts` (7) in Node;
  `section.browser.test.ts` (5) in Chromium with the real panel.
- The three the task names: no permission prompt without a press (`boot.test.ts`, "never
  asks without a press"); quiet hours move or drop an alert (`model.test.ts`); turning off
  deletes the subscription on the server (`boot.test.ts`, `section.browser.test.ts`).

## Merged with main

Migrations reached the Upcoming list on main while this was built (`forecastMigrations`,
#5053). The two changes to `upcoming/boot.ts` were combined: migration events join the
list first, then the notification plan is built from the same events, so "Notify me" works
on migration lines too.

## Found on the way

- While an eclipse is under way the list shows it and not the next one, so there was nothing
  to schedule. Notifications now get the list with events under way left out.

## Not done

- **An alert received with the tab closed** (the task's definition of done). It needs the
  signing key on Cloudflare and a real browser signed in to a push service.
- The settings are in the Upcoming panel, not in Options: the options drawer is behind its
  own flag and has no place to add a section from outside.
- The dev server registers no service worker, so "Notify me" there answers that the page
  has no background worker. Use a preview or production link.
- Not looked at on a real GPU page or a phone: the screenshots are owed with Paul's try.
