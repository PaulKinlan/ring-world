# 2026-12-11: today's ring card, `/day/<date>` and the calendar (`web-ring-of-the-day`, #4921)

Tool: Claude Code (Fable 5.2), thread "Build ring of the day". Idea G1, design 51. Builds on
`ringOfTheDay` in `@arcward/address` (#4920, pull request 4967).

## What changed

All behind `?flags=ring-of-the-day` (off by default; nothing changes on a bare link).

- `apps/web/src/flags/web-ring-of-the-day.ts`: the flag. Before boot it turns a `/day/...`
  path into the day's ring address in place (no reload); after boot it loads the card.
- `apps/web/src/ring-of-the-day/route.ts`: `/day/<date>`, `/day/today`, the `#day=` marker,
  refusal of future dates, and `dayHref`. In the main bundle (small, no DOM).
- `apps/web/src/ring-of-the-day/boot.ts`, `calendar.ts`, `style.ts`, `model.ts`,
  `progress.ts`: the card, the calendar dialog, their styles, the words and month grid, and
  reading the player's atlas progress. Loaded on demand.
- `pool-specs.test.ts`: the check #4920 could not hold: 1,000 days of rings each build a
  spec with nothing corrected, never a great ring, 1,000 distinct ring keys.
- `README.md`: the generated flag table (one new row). Design 51: "As built".

## Choices made here

- The day marker is in the fragment (`#day=2026-12-11`), not the query: `?day=` is already
  the ring's day length, and the address bar sync rebuilds the query from the address and
  would drop any parameter it does not know, but carries the fragment through.
- The redirect is done by the page, not the Worker (the task owns only `apps/web`). So a
  `/day/` link needs the flag, and has no link preview of its own: issue #4979.
- The calendar starts on 2026-12-11. Earlier dates still open by link.
- Future days in the calendar are empty squares: tomorrow's ring is not named early.
- The card sits under the ring panel in the HUD's top-left column, three short rows (about
  90 px), so it fits above the time panel at 1440x900.

## Checked

- `pnpm vitest run src/ring-of-the-day src/flags/web-ring-of-the-day.test.ts` in `apps/web`:
  41 tests pass (27 node, 6 flag, 8 in Chromium). The three the task names:
  - `/day/today` at 23:59:59.999 UTC and at 00:00:00.000 UTC opens different rings (route
    and flag tests, the flag test with a faked system clock);
  - a future date opens today's ring and the card says so, without naming tomorrow's ring;
  - with the flag off the flag is not among those switched on, so its code never starts.
- Locally (`pnpm dev`, headless Chromium, no GPU so the canvas is black):
  `/day/today?flags=ring-of-the-day` became
  `/r/lokon-fintis/ba-bil/-522.788,0?t=0.38&look=180,8&class=orbital&flags=ring-of-the-day#day=2026-12-11`
  and kept its marker after the address bar sync wrote the position;
  `/day/2030-01-01` opened today's ring with the note.
- On the preview (`https://7b66515d-arcward.kinlan-test.workers.dev`, commit `1575d13`,
  headless Chromium without a GPU): `/day/today?flags=ring-of-the-day` became
  `/r/lokon-fintis?class=orbital&flags=ring-of-the-day#day=2026-12-11`, the card read
  "Today's ring · Lokon Fintis · Orbital · you are here", "Past days" opened the calendar
  (`preview-calendar-1440.png`), and `/r/amber-hollow?class=small` with no flag had no card.
- `pnpm check` first failed two other browser tests (`live-presence/net-worker`,
  `mobile/integration`): my browser test reset the shared test page's address to its bare
  path. It now restores the exact address; the whole web browser suite passes (102 files).
- Link preview for a `/day/` link: none (plain `index.html`, no Open Graph tags). Filed as
  #4979 with what the Worker needs to do.

## Screenshots (`docs/log/ui/2026-12-11-web-ring-of-the-day/`)

| File | What |
| --- | --- |
| `page-other-ring-1440.png` | The whole page on another ring, card under the ring panel |
| `card-other-ring.png` | The top-left column close up: "Go there" and "Past days" |
| `card-on-todays-ring.png` | On today's ring: "you are here" and atlas progress |
| `card-future-date-refused.png` | `/day/2030-01-01`: the polite refusal |
| `calendar-1440.png` | The calendar on the first day |
| `calendar-phone-390.png` | The calendar at 390x844 |
| `page-1280x720.png` | A short window: see #4980 |
| `preview-calendar-1440.png` | The calendar on the Cloudflare preview |

Taken with Playwright Chromium from the cloud container (software rendering: HUD only, the
world is not drawn). Needs a look on a real GPU with the world behind it.

## Found, filed, not fixed here

- #4978: postcards are not kept or announced, so the calendar cannot show them (design 51
  asks for it). The calendar shows atlas progress only until that lands.
- #4979: Worker support for `/day/` (link previews, no flag needed).
- #4980: at 1280x720 the HUD's left column panels cover each other on `main`; the card is
  partly covered there too.

## Left unfinished

- Postcards on the calendar (#4978).
