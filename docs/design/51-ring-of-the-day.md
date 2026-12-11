# 51. Ring of the day (idea G1)

Status: **single-player version built behind `?flags=ring-of-the-day`**: the date-to-ring
function (`packages/address/src/daily`, #4920) and the card, `/day/` links and calendar
(`apps/web/src/ring-of-the-day`, #4921). Not built: postcards on the calendar (#4978), link
previews and a flag-free `/day/` (#4979), and the shared version.

## What the player gets

Each day there is one new ring, the same for everyone. Arrive, explore, and see how much of it has been found. When the day ends the ring stays reachable by its link, with a page of the best postcards and what was discovered. Yesterday's and last month's rings are all still there.

## How it works

- The day's ring is a function of the date: `ringOfTheDay(dateUTC)` picks a ring key from the date with the seeded generator, from a pool weighted towards rings that show well on arrival (smaller rings with a strong arch, varied classes, cylinders now and then). Any date can be computed by anyone, so there is nothing to host for the single-player version.
- As built (decision `2026-12-11-ring-of-the-day-pool-and-draw`, accepted by Paul 2026-12-11): days are dealt in decks of ten, each holding 4 small rings, 2 Bishop rings, 2 tuned rings, 1 orbital and 1 closed cylinder in a shuffled order, so the mix is exact over every ten days. Names are two words from the syllable table and cannot repeat for 140,625 days. `ringOfTheDay` returns the ring's ordinary address (`/r/<name>?class=...`), always with its class, so a day can never come up as a great ring.
- The day turns at 00:00 UTC for everyone, so "today's ring" is one ring worldwide. The page shows the countdown in the player's local time.
- Single-player version (now): a "Today's ring" card on arrival, your own atlas progress on it, and a calendar of past days with your own postcards. No streaks, no penalties for missing a day.
- Shared version (with M4): surveys by anyone fill a shared atlas for the day (which sectors and features have been found, and by how many people, never free text). At the end of the day the atlas and the chosen postcards are frozen into a gallery at a stable address, `/day/2026-12-11`.
- It pairs with vista hunts (design 57): the day's ring carries the day's hunt.

## As built: the page (`web-ring-of-the-day`)

- **Card.** "Today's ring" sits in the top-left column under the ring panel: the ring's name, its kind, "Next in 6 h 30 min · at 16:00" (the turn of the day on the player's own clock), a "Go there" link and "Past days". On today's ring it says "you are here" and shows the finds in the player's atlas. It collapses to one line. No streaks.
- **Links.** `/day/<yyyy-mm-dd>` and `/day/today` (also `/day`) open that day's ring at its normal address, in place before the page boots, with the day kept in the fragment: `/r/lokon-fintis?class=orbital#day=2026-12-11`. The fragment is used because `?day=` already means the length of the ring's day, and it is the part of the link the address bar sync leaves alone. The marker only counts while the page is still on that day's ring.
- **Refusals.** A date after today (UTC) opens today's ring and the card says "25 December 2026 is not here yet. This is today's ring." Tomorrow's ring is never named early, in the card or the calendar. Something that is not a date gets the same treatment.
- **Calendar.** A month grid from 11 December 2026 (the first day) to today, Monday first. Each past day shows its ring's name, a dot for its kind and a tick with the number of finds the player's atlas holds for that ring (read from the atlas store's database, matched by ring key). Picking a day shows it in words with a "Go to this ring" link.
- **While it is behind the flag** every link the card and calendar make carries the page's `flags=` value, or the page that opens would not know what `/day/` means.

## What it builds on (checked on `main` at `4ae639e`)

- `packages/address`: ring keys and world addresses; `packages/ringspec`: presets and classes.
- Decision `2026-12-08-one-public-world-per-ring`.
- `apps/web/src/postcard`, `ring-atlas`, `atlas-store`.
- `apps/web/src/first-light`: the arrival view.

## Limits and risks

- The generator is not frozen until launch. A past day's ring can look different after a generator change; the gallery keeps the postcards as images, and the page says the ring has shifted since.
- The shared version writes to the server and needs real identity first (issue #4859) and the hidden demo presence gone (#4852).
- One ring for the whole world concentrates load on its shared data. The shared atlas is counts per sector, which is small.

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| RD1 | Start with the single-player version now | Yes |
| RD2 | Pool of rings | Small and medium rings mostly, a cylinder about one day in ten, never a great ring on arrival |
| RD3 | Gallery postcards | Players offer their own; shown without names until identity exists |

## Flag and tasks

Flag: `?flags=ring-of-the-day`. 4 tasks, one issue each.

| Task | Package | Size | Group | What |
| --- | --- | --- | --- | --- |
| `address-ring-of-the-day` | `packages/address` | S | 1 | The ring for a date |
| `web-ring-of-the-day` | `apps/web` | M | 1 | Today's ring card, the /day address and the calendar of past days |
| `collector-day-atlas` | `apps/collector` | M | 3 | A shared atlas for the day's ring, frozen at midnight UTC |
| `web-day-gallery` | `apps/web` | M | 3 | The shared atlas view and the gallery page for past days |

## When

Group 1, "now": needs nothing that is not already on the default page. Tasks in an earlier group can start earlier, as the table shows.
