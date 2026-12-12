# 46. The ring keeps time while you are away (idea W6)

Status: **built behind `?flags=ring-alerts`**: the search, the Upcoming list and notifications (which also need `ring-real-time`, and the signing key on Cloudflare). Idea W6 of
`docs/reviews/2026-12-11-gap-audit-and-ideas.md`. Paul asked for every idea to be planned
and scheduled (`docs/decisions/2026-12-11-all-ideas-planned-and-scheduled.md`). Written by
Claude Code (Fable 5.2) on 2026-12-11. When it is built is in
`docs/plan/2026-12-11-ideas-schedule.md`.

## What the player gets

A list in the game of what is about to happen at your camp and your cairns: "Eclipse over your camp in ten minutes." "The migration reaches your valley today." With the game installed and notifications allowed, the same lines arrive when the game is closed, and the app icon shows a badge.

## How it works

- Eclipses, seasons, weather and migrations are functions of place and time. So "what happens next here" is a search over the next few days of those functions, done on the player's machine. Nothing has to be simulated while they are away.
- Part one is the in-game list ("Upcoming"), for watched places the player picks: camp, cairns, pinned waypoints. It is useful with no notifications at all and is built first.
- Part two is notifications. The game computes the next few events and asks the server to send one short message at each time. The server keeps only: a push subscription, a time, and a line of text made from generated names. It never learns the player's position beyond what the line says.
- The server side is a table in D1 and a scheduled Worker that sends what is due each minute through Web Push. Sending needs a signing key pair; the private key is a Worker secret set through the Cloudflare connector, not a repository secret.
- Limits: opt in per kind of event; at most 6 pending alerts per device and 3 a day; quiet hours in the player's local time; one tap to turn everything off. Opening the game clears the badge.
- Installing: the page already registers a service worker (`apps/web/src/sw.ts`). The install prompt is offered once, after the player has pinned a place, never on arrival.

## As built: the search (`sim-upcoming-events`, #4904)

`upcomingEvents(ctx, place, fromS, toS, kinds?, options?)` in `packages/sim/src/upcoming`
returns `{ kind, startS, endS, strength, where, detail }`, earliest first, in game seconds.

| Kind | What counts | Read from |
| --- | --- | --- |
| `eclipse` | Less than half the star shows. On orbital rings and cylinders this is the night. | `lightAt` |
| `first-light` | The star returns: from 2% showing to 98%. | `lightAt` |
| `season-turn` | The season phase enters a new quarter (a moment). | `weatherInto` |
| `storm` | Rain, snow or dust at rate 0.3 or more for at least 15 game minutes. | `weatherInto` |
| `migration` | The seasonal wave within 85% of its peak at the place, if that peak is 0.35 or more. | ecology grid flow |

- An event already under way is returned with its real start, so the list can say "now".
- The coarse pass samples on a grid of absolute times, so asking a minute later returns the same
  events at the same times.
- `migration` needs the ecology grid passed in (`ctx.ecology`); without it that kind is empty.
  It is a forecast from the grid as it stands, not a promise.
- On a ring with a short day (the small ring's is 75 minutes) eclipses fill the list. The panel
  should show the next one per kind and place, not every one.

## As built: the list (`web-upcoming-panel`, #4905)

With `?flags=ring-alerts` an "Upcoming" panel sits with the play controls on the right. The
player watches up to eight places per ring (cairns, pins, the ring's landmarks, or "where I
stand"), kept in this browser. Once a minute each place is searched and the panel shows up to ten
lines: the event under way or the next one per place and kind, with the time on the player's own
clock and a "Set waypoint" button. A season turn is listed once for the whole ring.

Migrations are listed too where ecology is on (`?flags=ecology`, issue #5053). The ecology grid
lives in the sim worker, so each refresh sends the worker `forecastMigrations` with the watched
places and the same window, and searches the other kinds on the page while it waits. The worker
answers `migrationForecast` from `upcomingEvents(..., ['migration'])` against its live grid, read
at the game time the grid's step stands for (`getEcologyGridTimeS`). The reply carries the
request's `id`, so an answer to an earlier refresh is dropped. If the grid is not built yet the
answer says `available: false`; if no answer comes within 2 s the list is drawn without
migrations. Either way the other lines are unchanged. Eight places over three days take about
1.4 ms in the worker (`packages/sim/src/upcoming/forecast.test.ts`).

Not there yet:

- **Times that hold between visits.** The game clock starts from the address's time of day on
  every load and can be paused, sped up and jumped, so a real time is only true while the page
  stays open. The list copes (it re-reads the clock each minute); notifications cannot. How a
  ring keeps time between visits has to be chosen before part two starts (issue #5052).

## As built: notifications (`collector-push-schedule` #4906, `web-ring-alerts` #4907)

The choices made while building are in decision
`2026-12-11-ring-notifications-as-built` (accepted by Paul, 2026-12-12).

**On the page.** Each line of the Upcoming list has a "Notify me" button. Pressing it is the
only thing that makes the browser ask for permission. It turns that kind of event on (eclipses
and nightfall, first light, season turns, storms, migrations), and the button reads
"Notifying" on every line of that kind. Under the watched places a "Notifications" section has
a checkbox per kind, quiet hours, "Turn all off" (one press: the server deletes the
subscription and its alerts, the browser unsubscribes) and, once after a place is first
watched, "Install Arcward". Every minute the page works out the next alerts for the ring it is
on (ten minutes before each event, at most three for one day and six in all), schedules the
ones the server does not have and cancels the ones that are no longer true. Opening the game
clears the badge. Code: `apps/web/src/ring-alerts/`; the choices are kept in
`arcward.ring-alerts.v1` in this browser.

**On the server.** Routes under `/_/push/`, two tables in D1 (`push_subscriptions`,
`push_alerts`) and a run once a minute that sends what is due through Web Push and deletes
it. The message is encrypted for the one browser (RFC 8291) and signed with the Worker secret
`PUSH_VAPID_PRIVATE_KEY` (RFC 8292), all with WebCrypto, no library. The server builds the
sentence from a template id, the ring's name and a kind of place or a generated name: there is
no field a sentence could arrive in. Code: `apps/collector/src/push/`.

**In the service worker.** `push` shows the one line with the ring's name as its title and
sets the badge; a tap opens (or focuses) that ring's page. A message that is not exactly the
server's shape shows a plain "Something is about to happen on your ring" and opens `/`.

Not there yet:

- No notification has been received on a real device. It needs the signing key and a real
  browser signed in to a push service; the cloud test browser has none.
- Alerts are only for the ring the game is open on; another ring's alerts stay as they were
  until that ring is opened again.
- The settings sit in the Upcoming panel, not in Options (the options drawer is still behind
  its own flag).

## What it builds on (checked on `main` at `4ae639e`)

- `packages/light`: eclipse and day or night as a function of time.
- `packages/worldgen/src/weather` and `ecology`: weather, seasons and migration as functions of time (M3).
- `apps/web/src/eclipse-watch`, `waypoints`, `cairns`: existing pieces to read before starting.
- `apps/collector`: the Worker and D1.

## Limits and risks

- Notifications are easy to make annoying. Defaults are few and quiet, and the whole feature is opt in.
- The generator is not frozen (`generator-version-dev`). A prediction made today can be wrong after a generator change; alerts are recomputed whenever the game opens, and stale ones are cancelled.
- Server cost: one small D1 row per pending alert and one scheduled run a minute. The weekly cost audit should watch it.
- Text in a notification must be built from generated names only, never from another player's text (design 40).

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| RT1 | Send notifications through our server, or keep it in-game only | In-game list first; notifications as the second step |
| RT2 | Which events | Eclipses and season turns first; migrations and storms once M3 is on by default |
| RT3 | Limits | 6 pending, 3 a day, quiet hours 22:00 to 08:00 local |

## Flag and tasks

Flag: `?flags=ring-alerts`. 4 tasks, one issue each.

| Task | Package | Size | Group | What |
| --- | --- | --- | --- | --- |
| `sim-upcoming-events` | `packages/sim` | M | 1 | What happens next at a place: a search over the time functions |
| `web-upcoming-panel` | `apps/web` | S | 1 | The "Upcoming" list and watched places |
| `collector-push-schedule` | `apps/collector` | M | 2 | Store and send timed notifications |
| `web-ring-alerts` | `apps/web` | M | 2 | Notifications, install prompt and badge for watched places |

## When

Group 2, "with the Living Ring": starts when M3 is on by default (issue #4853). Tasks in an earlier group can start earlier, as the table shows.
