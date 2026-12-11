# 51. Ring of the day (idea G1)

Status: **built behind `?flags=ring-of-the-day`**: the date-to-ring
function (`packages/address/src/daily`, #4920), the card, `/day/` links, calendar and local postcards
(`apps/web/src/ring-of-the-day`, #4921, #4978), link previews and flag-free `/day/` pre-boot (#4979),
the collector shared atlas & freeze endpoints (`apps/collector/src/day-atlas`, #4922), and the shared
atlas view, arch layer, postcard offering, and past-day gallery (`apps/web/src/day-gallery`, #4923).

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

## As built: the shared atlas (`collector-day-atlas`, #4922)

- **Routes (`apps/collector/src/day-atlas/`, D1 migration `2026-12-11-day_atlas.sql`):**
  - `POST /day/:date/survey` — accepts strictly `{ sectorId, featureId? }` (zero free text; unexpected keys refused with `400`). Sector IDs (`i/j` or pronounceable sector words) are checked against `sectorBoundsFor(spec, i, j)` for that day's ring, and feature IDs are verified against the generated `sectorFeatures(ctx, i, j)` list (LRU-cached per ring/sector).
  - `GET /day/:date/atlas` — returns one compact JSON document (`version`, `date`, `ring`, `frozen`, `frozenAt`, `surveyors`, `sectorsFound`, `featuresFound`, `sectors` capped at 512, `features` capped at 2,048, `postcards` capped at 64) with zero player names or identity hashes.
  - `POST /day/:date/postcard` (optional `?sector=<sectorId>`) — accepts `image/webp`, `image/jpeg`, or `image/png` up to `256 KiB` and `2048×2048 px`, verified by container magic bytes and header dimension parsing (rejecting SVG/HTML and mismatched payloads). Content-addressed by SHA-256 (`<= 4` per identity per day, `<= 64` per day), stored in `DAY_POSTCARDS_BUCKET` (R2) when bound or D1 `day_atlas_postcard_blobs` fallback, and served immutably at `GET /day/:date/postcard/:id` with `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`.
- **Identity & rate limits.** Write routes authenticate via an HMAC-SHA256 signed `HttpOnly; Secure; SameSite=Strict` `arcward_id` cookie (Threat Model 40 §6 / #4859 minimum version), failing closed (`503`) outside `ENV=dev` when `IDENTITY_SECRET` is unset, rejecting tampered cookies (`401`), and hashing identities per UTC day (`SHA-256(date, playerId)`) so one identity counts once per feature and once per sector without cross-day tracking. Every write route consults both per-identity and per-IP rate limits (`RL_WORLD_WRITE_ID` / `RL_WORLD_WRITE_IP` + isolate hourly quotas, #4862).
- **Freeze at midnight UTC.** Past dates (`date < todayUTC`) immediately refuse writes (`409 day_frozen`), materialize an idempotent frozen snapshot into `day_atlas_frozen` (`freezeDayAtlas` / `freezePendingPastDays`), and serve `GET /day/:date/atlas` with `Cache-Control: public, max-age=31536000, immutable` and `ETag` (`304` on `If-None-Match`). Pre-epoch dates (`< 2026-12-11`) return an empty immutable frozen document with zero D1 writes. Live today responses clamp `max-age` to `<= 15 s` and never cross `00:00 UTC`. Future dates (`> todayUTC`) return `404` (`no-store`) without revealing tomorrow's ring.

## As built: the shared atlas view and past-day gallery (`web-day-gallery`, #4923)

- **Found-so-far layer (`apps/web/src/day-gallery/found-layer.ts`):** When on a daily ring and `GET /day/:date/atlas` is reachable with surveyed sectors, renders a horizontal circumference heat band inside the Atlas panel (`.aw-p-atlas`) and a pointer-transparent Canvas 2D overlay (`z-index: 6`) lighting surveyed sectors on the overhead arch proportionally to surveyor count. Both hide cleanly whenever the server is unreachable, no sectors are found yet, or Clean View (`.aw-clean`) is active.
- **Gallery modal (`apps/web/src/day-gallery/gallery.ts`):** Opened from the "Gallery" action on the Today's Ring card or atlas strip for either a live day (`Live today`) or a frozen past day (`Frozen archive`, with the generator-shift notice). Shows explorer/sector/find/postcard counts, the found-so-far ring strip, chronologically offered postcards with a click-to-inspect lightbox (strictly no voting, no ranking, and zero player names), and a "Walk this ring" link to `/day/:date`.
- **Postcard offering (`apps/web/src/day-gallery/offer.ts`):** Listening to `arcward:postcard` captures on today's live ring surfaces an accessible `"Offer this postcard to today's gallery"` bar that downscales to `<= 256 KiB` when needed, uploads anonymously via `POST /day/:date/postcard`, and refreshes the gallery. Never shown for frozen past days or non-daily rings.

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
