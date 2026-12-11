# 2026-12-11: web-upcoming-panel (#4905)

Tool: Claude Code (Fable 5.2), Paul's Claude project, thread "Build the ring keeps time".

Task: `docs/tasks/web-upcoming-panel.md` (idea W6, design 46). Flag `ring-alerts`, off by
default. Depends on `sim-upcoming-events` (#4904, merged as PR 5035 the same evening).

Try it: `/r/amber-hollow?flags=ring-alerts`, then "Upcoming" among the play controls on the
right, "Watched places", "Watch where I stand".

## What I did

- `apps/web/src/flags/web-upcoming-panel.ts` registers `ring-alerts` and loads the rest on demand.
- `apps/web/src/upcoming/`:
  - `model.ts` (pure): turns the sim's events into lines. One line per watched place and kind
    (the event under way, or the next one), soonest first, at most ten. Times are on the
    player's own clock through `Intl.DateTimeFormat`: "in 10 min · 19:40", "tomorrow 02:07",
    "Sun 12:17", and "now, until 20:00" for an event in progress.
  - `store.ts`: watched places per ring in `localStorage` under `arcward.upcoming.watch.v1:<ring
    key>`, at most eight, names cleaned to one line of 48 characters.
  - `panel.ts`: a collapsed "Upcoming (n)" panel in the top right column with the play controls
    (the top left is taken on phones by the ring of the day and the magic window). Each line has
    "Set waypoint", which sends the sim the existing `setWaypoint` message. "Watched places"
    lists what can be watched: cairns (when `signal-cairns` announces them), your pins, the
    ring's six landmarks, and "Watch where I stand".
  - `boot.ts`: once a minute reads the game clock twice a second apart to measure how fast it
    runs, searches each watched place (one per task, so no long frame), and redraws.
- `apps/web/src/save-registry/stores.ts`: one `SAVE_SPECS` entry, `upcoming-watch`.
- `README.md`: flags table regenerated (`pnpm --filter @arcward/web flags:doc`).

## Choices I made (defaults from design 46 unless said)

- Kinds: eclipses and first light always; season turns where weather or ecology is on; storms
  where weather is on (choice RT2). Migrations are left out: see "Left for later".
- A season turn is listed once "across the ring", with no waypoint button, because it happens
  everywhere at once.
- The search window is three game days, or a day and a quarter of the ring's own day where that
  is longer (a great ring's day is more than five of ours).
- The eclipse line is named by the ring's light, with the same words the Time panel uses:
  Eclipse (shadow squares), Archlight (orbital), Nightfall (artificial).
- Game time is not real time: the Time panel can pause, speed up and jump it. The panel measures
  the speed each refresh; paused, a future line reads "when time runs again".
- There is no "camp" on the page yet, so the task's "camp" is "Watch where I stand".

## What I checked

- `model.test.ts` (13 tests): the same moment reads 19:40 in UTC, 20:40 in Paris, 11:40 in Los
  Angeles and 02:40 PM in New York; tomorrow and weekday names follow the local calendar; "now"
  for an event in progress; sped up and paused clocks; one line per place and kind; a season
  turn once; never more than ten; the store's limits and bad data.
- `boot.browser.test.ts` (5 tests, real DOM, the real search on a small and a great ring): the
  one-line hint with no watched places; real lines in local time and "now" after walking the
  clock into the dark; "Set waypoint" sends `setWaypoint`; watch and unwatch a landmark and a
  cairn, remembered per ring; cairn labels are text, not markup; waits for the ring's clock;
  hidden in clean view.
- By eye on the local page (`pnpm dev`, headless Chromium with software WebGPU, 1440 by 900,
  default flags plus `ring-alerts`), with three watched places on amber-hollow (tuned ring,
  12 hour day). The lines it showed, in the container's local time:

  | Line | When |
  | --- | --- |
  | Archlight at Arch-Shadow Sanctuary | in 3 h · 10:18 PM |
  | Archlight at Summit Observatory | in 3 h 58 min · 11:16 PM |
  | Archlight at Spot 1 | in 4 h 27 min · 11:45 PM |
  | Spring bloom begins across the ring | in 6 h 49 min · tomorrow 02:07 AM |
  | First light at Arch-Shadow Sanctuary | in 9 h 1 min · tomorrow 04:19 AM |
  | First light at Summit Observatory | in 9 h 59 min · tomorrow 05:17 AM |
  | First light at Spot 1 | in 10 h 28 min · tomorrow 05:46 AM |
  | Heavy rain over Summit Observatory | Sun 12:17 PM |

  Screenshots: `docs/log/ui/2026-12-11-web-upcoming-panel/page-1440.png` and `panel.png`.

  ![The Upcoming panel with real events](ui/2026-12-11-web-upcoming-panel/panel.png)

## What I learned

- The game clock restarts from the address's time of day on every load, so a real time shown
  here holds only while the page stays open at the same speed. That is fine for the list and a
  blocker for notifications: #5052.
- On a first visit at 844 by 390 the right column is already full (play controls, the privacy
  card); the collapsed panel sits under them and scrolls with the column. Not new with this
  flag, but the panel will want a home in the Tools dock when that exists (#5006).

## Left for later

- Migrations in the list: the ecology grid lives in the sim worker (#5053).
- A real "camp", and watching a cairn from the cairn's own panel.
- Notifications, install prompt and badge: `collector-push-schedule` (#4906) and
  `web-ring-alerts` (#4907), group 2. They should wait for the choice in #5052.
- Paul has not tried it yet; the flag default is unchanged.
