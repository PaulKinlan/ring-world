# 2026-12-11: the ring for a date (`address-ring-of-the-day`, #4920)

Tool: Claude Code (Fable 5.2), thread "Build ring of the day". Idea G1, design 51.

## What changed

- `packages/address/src/daily/pool.ts`: the pool as data (choice RD2): per ten days, 4 small
  rings, 2 Bishop rings, 2 tuned rings, 1 orbital, 1 closed cylinder; never a great ring.
- `packages/address/src/daily/daily.ts`:
  - `ringOfTheDay(dateUTC)`: the day's ring name, pool entry and ordinary address.
  - `dayOf(now)`: the UTC date of an instant. `dayNumber` / `dateOfDay`: date to day number
    and back, by integer calendar arithmetic (no `Date`, so no time zone can leak in).
  - `msUntilNextDay(now)`: for the countdown on the card.
- `packages/address/src/index.ts`: exports the above (the package's public entry; not in the
  task's `owns`, but the only way another package may reach it).
- `packages/address/README.md`, design 51 (status and "as built"), and a proposed decision,
  `docs/decisions/2026-12-11-ring-of-the-day-pool-and-draw.md`.
- Before this, pull request 4962 added the workspace dependency on `@arcward/rng` in its own
  `dependencies` pull request.

## Where it departs from the task file

- The task asks for `ringOfTheDay(dateUTC): RingKey`. It returns the ring's address instead
  (name plus `class=` and, for cylinders, `ends=caps`). `@arcward/address` is layer 2 and
  cannot import `@arcward/ringspec` (layer 3), which builds keys, and the page needs a link,
  which a key cannot give back. The key is one call away:
  `ringKey(ringSpecFromName(a.ring, a.overrides).spec)`.
- "Every ring passes the spec validator" cannot be a test in this package for the same
  reason. I ran it once from `apps/web` (below) and the permanent test goes in with
  `web-ring-of-the-day` (#4921).

## Checked

- `pnpm vitest run` in `packages/address`: 142 tests pass, 33 of them new. Over 1,000
  consecutive days from 2026-12-11: all 1,000 names distinct (so no repeat within 365 days),
  each kind's share within 0.01 of its stated share from four different start dates, every
  deck of ten exact, every address survives `formatAddress` then `parseAddress` unchanged.
  Date edge cases: leap days (2028, 2000, not 2100, not 2027), year end, 15 malformed
  strings refused, `dayOf` at 23:59:59.999 and 00:00:00.000 UTC and with offset time zones.
- One-off run from `apps/web` (scratch test, not committed): for the same 1,000 days,
  `ringSpecFromName(address.ring, address.overrides)` built a spec every time with nothing
  corrected, 1,000 distinct ring keys, and no great ring.
- Speed: 1,000 days in 4.6 ms (best of `measureBudget` rounds, Node 22, cloud container); the test's budget is
  50 ms and it fails only at 500 ms.

## The next 14 days

Radius and width are from the ring spec built on `main` at `c0d8a3e`; the generator is not
frozen until launch, so sizes can shift, but names and classes only change if the draw does.

| Date (UTC) | Address | Pool entry | Radius | Width | Ring key |
| --- | --- | --- | --- | --- | --- |
| 2026-12-11 | `/r/lokon-fintis?class=orbital` | orbital | 2608930 km | 7121 km | `1-dev:e90aeccdbbe15ee7:e26538f860facdfc` |
| 2026-12-12 | `/r/bukes-kulpo?class=small` | small | 8469 km | 268 km | `1-dev:e169dd166fdf2631:b36aa5befd6df169` |
| 2026-12-13 | `/r/rakar-heza?class=bishop` | bishop | 1669 km | 207 km | `1-dev:0a8ba0df0e7b88db:acf9d3a57eba31d8` |
| 2026-12-14 | `/r/hehu-lustus?class=tuned` | tuned | 468449 km | 7468 km | `1-dev:3d2b84739924a657:9a0448cc441c47cb` |
| 2026-12-15 | `/r/vihil-bosbil?class=small` | small | 9679 km | 349 km | `1-dev:665c8b64615ea5d1:0a9cbe2faabd7a83` |
| 2026-12-16 | `/r/mohen-parsus?class=small` | small | 7802 km | 206 km | `1-dev:3fb3fc2d01746ed3:fa820ad247509a3f` |
| 2026-12-17 | `/r/dugus-gesbas?class=bishop` | bishop | 1252 km | 507 km | `1-dev:7ef79e9c89e3c10f:769756c9dd46d551` |
| 2026-12-18 | `/r/sagor-lulful?class=small` | small | 11223 km | 220 km | `1-dev:0fef98359e506f9e:83c3d445df2fcbe4` |
| 2026-12-19 | `/r/kegi-bote?class=bishop&ends=caps` | cylinder | 70 km | 14 km | `1-dev:48d9ed20580173c5:16cdf2e00f63772b` |
| 2026-12-20 | `/r/zigal-gesne?class=tuned` | tuned | 179194 km | 11290 km | `1-dev:185087daa582f8e2:28011693517f1870` |
| 2026-12-21 | `/r/nofun-bumes?class=small` | small | 14519 km | 322 km | `1-dev:4a292ff1b5905ef0:ab6bfbf0ec5e6a12` |
| 2026-12-22 | `/r/fufis-vulhi?class=orbital` | orbital | 2394898 km | 2101 km | `1-dev:c8f10d601e762bc3:3b0d87c045d56449` |
| 2026-12-23 | `/r/tafer-fisa?class=bishop&ends=caps` | cylinder | 37 km | 252 km | `1-dev:d7b29023eee57321:db9b8c70b7ae9dc0` |
| 2026-12-24 | `/r/lefa-rustin?class=small` | small | 4214 km | 443 km | `1-dev:6a768f4479c6d7bb:08ba13b019b62984` |

## Learned

- The address query parameter `day` is already the day length (`?day=6h`). The "day marker"
  that `web-ring-of-the-day` keeps in the URL needs another name.
- `generator` in `RingOverrides` is not written by `formatAddress`, so a cylinder that a link
  can express is `class=bishop&ends=caps` with the default generator.
- The cloud container has no `wat2wasm`; `apt-get install -y wabt` makes
  `packages/audio/src/salar-saltflats/wasm.test.ts` pass, which a lock file change needs
  because it makes every package count as affected.

## Left unfinished

- Nothing in this task. `web-ring-of-the-day` (#4921) is next: the card, `/day/<date>`, the
  calendar, the flag, and the spec validity test.
- Paul to accept or change the proposed decision (the mix is the part he may care about).
