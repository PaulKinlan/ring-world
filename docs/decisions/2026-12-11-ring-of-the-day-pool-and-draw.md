# Ring of the day: the pool, the draw, and what the function returns

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul, 2026-12-11 19:35 UTC, by choosing "Accept as built" on the decision card (the alternatives offered were only small rings and cylinders, more cylinders, or ask later). Proposed by Claude Code (Fable 5.2) while building `address-ring-of-the-day` (#4920).

## Context

Design 51 (idea G1) says the day's ring is a function of the UTC date, drawn from a pool
"weighted towards rings that show well on arrival", with choice RD2's default: small and
medium rings mostly, a cylinder about one day in ten, never a great ring. It does not give
the shares, say how the draw works, or say how a ring is named. The task file asks for
`ringOfTheDay(dateUTC): RingKey`, but a ring key is built by `@arcward/ringspec` (layer 3)
and `@arcward/address` is layer 2, so it cannot build one; and a key cannot be turned back
into a link, which is what the page needs.

## Decision

1. **Shares, exact per ten days.** Days are dealt in decks of ten (day number divided by
   ten). Every deck holds: 4 small rings, 2 Bishop rings, 2 tuned rings, 1 orbital, 1 closed
   cylinder (`class=bishop&ends=caps`). The order inside a deck is shuffled with the shared
   seeded generator from the deck's number. So the mix is exact over every ten days, not
   only on average, and there is never a run of many cylinders or a month without one.
2. **Every day names its class.** A bare name draws its class from its seed and could come
   up as a great ring, so the day's address always carries `class=`.
3. **Names.** Two words of two syllables from the existing syllable table (the same one
   behind sector words and "New world" names), so they are Arcward's own (#4855). The first
   word walks through all 140,625 two-syllable words before repeating, so a name cannot
   come round again for about 385 years; the second word is drawn from the day's seed.
4. **What it returns.** `ringOfTheDay(date)` returns the date, the day number, the ring
   name, the pool entry's id and the ring's ordinary address (`/r/<name>?class=...`). The
   ring key comes from that address the usual way in `@arcward/ringspec`. The check that
   every day's ring builds a valid spec lives with `web-ring-of-the-day` (#4921), the first
   place that may import both packages.
5. **Root seed** `arcward:ring-of-the-day:1`. The day number is whole days since
   1970-01-01 UTC.

## Consequences

- Any date's ring can be computed by anyone, offline. Nothing is hosted.
- Changing the pool, the shares, the shuffle, the name rule or the root seed changes the
  ring of every day, past days included, and so breaks "yesterday's ring is still there"
  for links of the form `/day/<date>` (links to the ring's own `/r/...` address keep
  working regardless, decision 0008). A pinned test in `daily.test.ts` fails when that
  happens. Until launch this is allowed, like the generator; after launch a change needs a
  new root seed that applies from a start date, keeping the old draw for earlier days.
- If Paul wants a different mix (for example more cylinders, or orbitals dropped as too
  large to show their arch), it is a two-line change in `packages/address/src/daily/pool.ts`.
