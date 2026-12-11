# 51. Ring of the day (idea G1)

Status: **the date-to-ring function is built** (`packages/address/src/daily`, task
`address-ring-of-the-day`, #4920); the page, calendar and shared parts are not. Idea G1 of
`docs/reviews/2026-12-11-gap-audit-and-ideas.md`. Paul asked for every idea to be planned
and scheduled (`docs/decisions/2026-12-11-all-ideas-planned-and-scheduled.md`). Written by
Claude Code (Fable 5.2) on 2026-12-11. When it is built is in
`docs/plan/2026-12-11-ideas-schedule.md`.

## What the player gets

Each day there is one new ring, the same for everyone. Arrive, explore, and see how much of it has been found. When the day ends the ring stays reachable by its link, with a page of the best postcards and what was discovered. Yesterday's and last month's rings are all still there.

## How it works

- The day's ring is a function of the date: `ringOfTheDay(dateUTC)` picks a ring key from the date with the seeded generator, from a pool weighted towards rings that show well on arrival (smaller rings with a strong arch, varied classes, cylinders now and then). Any date can be computed by anyone, so there is nothing to host for the single-player version.
- As built (decision `2026-12-11-ring-of-the-day-pool-and-draw`, proposed): days are dealt in decks of ten, each holding 4 small rings, 2 Bishop rings, 2 tuned rings, 1 orbital and 1 closed cylinder in a shuffled order, so the mix is exact over every ten days. Names are two words from the syllable table and cannot repeat for 140,625 days. `ringOfTheDay` returns the ring's ordinary address (`/r/<name>?class=...`), always with its class, so a day can never come up as a great ring.
- The day turns at 00:00 UTC for everyone, so "today's ring" is one ring worldwide. The page shows the countdown in the player's local time.
- Single-player version (now): a "Today's ring" card on arrival, your own atlas progress on it, and a calendar of past days with your own postcards. No streaks, no penalties for missing a day.
- Shared version (with M4): surveys by anyone fill a shared atlas for the day (which sectors and features have been found, and by how many people, never free text). At the end of the day the atlas and the chosen postcards are frozen into a gallery at a stable address, `/day/2026-12-11`.
- It pairs with vista hunts (design 57): the day's ring carries the day's hunt.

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
