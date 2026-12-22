# 61. Ring time: every ring keeps real time

Status: **built behind `?flags=ring-real-time`** (2026-12-11, PRs 5075, 5081 and the `web-ring-real-time` pull request; see "As built" below). Decided in principle: Paul chose "Real time, always" on a card on
2026-12-11 19:49 UTC (`docs/decisions/2026-12-11-ring-time-is-real-time.md`). Written by
Claude Code (Fable 5.2). It came out of building idea W6 (issue #5052).

## The problem

The game clock starts from the time of day in the address on every load, can be paused,
sped up and jumped, and is never saved. So nothing can be promised for a real time: an
eclipse "at 22:14" moves when the page reloads. Notifications (46), signal fires (52),
migrations (58), vista hunt windows (57) and the ring of the day (51) all need a ring's
time to mean the same thing for everyone and across visits. Shared worlds (22) need one
sky for everyone in any case.

## The rule

- **Ring time is a fixed function of the real clock.** `ringTimeS(spec, nowMs)` is the
  number of seconds since a fixed epoch (2026-01-01T00:00:00Z), with an offset derived from
  the ring's seed so that rings do not all share one noon. It is the same on every machine
  and after every reload. Each ring keeps its own day length; only the starting point is
  tied to the real clock.
- **The world runs on ring time.** Light, weather, seasons, migrations, fires and upcoming
  events all read it.
- **Pause, speed and jump become a preview.** They set a viewing time, as photo mode already
  does, and show a clear "Previewing another time" mark with one button, "Return to now".
  Anything that counts (a vista hunt, a migration stage, a lap, a fire's burn time, an
  alert) uses ring time, never the preview.
- **A time in a link is a preview too.** `/r/<ring>?t=...` opens showing that time of day,
  marked as a preview, with "Return to now". A link with no time opens at now. Shared views
  keep working.
- **First arrival keeps its box-art moment.** The `first-light` arrival is a preview of the
  nearest first light, and then eases to now.
- The machine's clock can be wrong. In single-player that only affects that player. In
  shared worlds the server's clock is the authority and the client adjusts to it.

## What changes in the code

- `packages/sim/src/clock`: the clock gains the ring-time source and a separate viewing
  offset; `setTime` and `setTimeScale` act on the offset.
- `apps/web/src/app.ts`: boot sets ring time from the real clock, and the address's time
  becomes the viewing offset.
- The Time panel, photo mode and the Upcoming panel read which of the two they are showing.
- Benchmarks, tests and reference views keep a fixed clock (they pass an explicit time), so
  no baseline moves.

## Flag and tasks

Flag: `?flags=ring-real-time`, then on by default once Paul has tried it (it is his
decision, so no further card is needed for default-on unless something looks wrong).

| Task | Package | Size | What |
| --- | --- | --- | --- |
| `sim-ring-real-time` (#5069) | `packages/sim` | M | Ring time from the real clock; viewing offset; what counts reads ring time |
| `web-ring-real-time` (#5070) | `apps/web` | M | Boot at now; link time and Time panel as previews; "Return to now"; flag |

W6's notification tasks (#4906, #4907) start only after both have merged.

## Choices

| Id | Choice | Default |
| --- | --- | --- |
| RT4 | Epoch and per-ring offset | 2026-01-01 UTC, offset from the seed |
| RT5 | How long a preview lasts | Until "Return to now" or a reload |

## As built (2026-12-11)

- `ringTimeS` and the clock's `real` mode are in `packages/sim/src/clock/clock.ts`. The
  per-ring offset is a hash of the seed spread over one of the ring's own days.
- **Shared clock (#7430).** On `/w/` in real mode the page samples the uncached `Date` of
  `HEAD /health`, comparing the middle of that second to the midpoint of the round trip.
  It shares the offset with the sim for clock corrections and ring changes. A sample takes
  at most two seconds; refresh after five minutes, retry after 30 seconds on failure. Until
  the first sample the local clock runs; an outage keeps the last offset. Leaving shared
  play cancels sampling and restores the local clock.
- **Same-seed class swaps re-anchor.** `isSameRingForClock` (`clock.ts`) keeps the real-time
  anchor only for an identical (or structured-cloned) ring; a change of seed, circumference,
  width, spin, light or ring class re-anchors the offset and day length (4ccaac6bf, #5366).
- Main asks for the mode with `setClockMode` and leaves a preview with `returnToNow`; the
  sim's `view` message carries `ringNowS` and `previewing` in `real` mode.
- **Old-style times fold.** Everything in the page that sets a time (the link's `t`, the Time
  panel, photo mode's dial, first light) asks for a time of day as seconds into the ring's
  first day. In `real` mode `setTime` moves a time more than a day behind now forward to its
  next occurrence, so each of those is a preview of "that time of day, next" with no change
  to the caller.
- A preview is an offset **or** a speed other than 1 (a pause is a preview at once).
- An address at now has no `t`. A preview's address keeps its `t`, so a shared preview opens
  as a preview.
- First arrival: the browser keeps one record, `arcward.arrived.v1` (save registry name
  `arrived`). Only a first arrival with no time in the link gets first light's jump; that
  preview is not marked, and it eases to now when the first-light steps are done or after
  90 seconds. Later visits open at now and first light leaves the clock alone.
- "Return to now" runs the sky back over 1.4 s (at once with reduced motion, or when the
  preview is more than a day away).
- Counting sim readers (`ecology`, `journal`, `markings`, `cairns`, `echo-stones`,
  `artifacts`, `gear`, `transit/relay`, `survival`) read `ringNowS(world.clock)` (#5080),
  while `agent-api/observe.ts` reports both `simTimeS` and `ringTimeS`. Saved snapshots
  crossing between `free` and `real` clock epochs re-anchor their newest timestamp to
  `ringNowS(world.clock)` on load (`docs/decisions/2026-12-11-ring-time-saved-timestamps.md`).
  Preview/display readers (`fauna`, `system-space`, `transit` shadow flicker, `survey`,
  `replay`, view snapshot) keep `world.clock.timeS`.
