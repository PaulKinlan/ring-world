# 2026-12-11 sim-ring-real-time (#5069)

Claude Code (Fable 5.2), thread "Make rings keep real time". Design
`docs/design/61-ring-time.md`, decision `2026-12-11-ring-time-is-real-time`.

## What was built

- `packages/sim/src/clock/clock.ts`
  - `ringTimeS(spec, nowMs)`: pure. Seconds since 2026-01-01T00:00:00Z (`RING_EPOCH_MS`) plus
    `ringOffsetS(spec)`, a hash of the seed spread over one of the ring's days, so rings do
    not share a noon. `realTimeMsOfRingTime` is its inverse (for showing local times).
  - The clock's `real` mode: `enterRealTime(clock, spec, nowMs)`, `enterFreeTime`,
    `returnToNow`, `syncRingClock(clock, nowMs)`, and the readers `clockMode`, `ringNowS`,
    `isPreviewing`. In `real`, `timeS` is ring time plus the viewing offset; `setTime` and
    `setTimeScale` move only the offset; a tick advances ring time by the real `dtS` whatever
    the scale.
  - The ring-time fields (`mode`, `ringNowS`, `offsetS`, `previewing`, `ringOffsetS`, `dayS`) are
    optional on `RingClock extends Clock` and absent in `free`, so a plain `{ timeS, scale }`
    is still a free clock and `packages/sim/src/core/types.ts` did not change.
  - `setTime` in `real` mode folds old-style times. Every caller in the page (the link's `t`,
    the Time panel, photo mode's dial, first light) asks for a time of day as seconds into the
    ring's first day, which in ring time is months ago. A time more than a day behind now is
    moved forward by whole days to its next occurrence, in `[now, now + one day)`; a time
    within a day of now, or ahead, is literal. So those callers need no change to become
    previews of "that time of day, today".
  - `previewing` is true for an offset **or** a scale other than 1, so a pause shows as a
    preview from the moment it is pressed (the task file said "offset is non-zero"; a pause
    has no offset until the next tick).
- `packages/sim/src/worker.ts` (outside the task's `owns`; the smallest wiring that makes
  the contract messages of PR 5075 work): handlers for `setClockMode` and `returnToNow`;
  `view` carries `ringNowS` and `previewing` in `real` mode only; a `setRing` for a
  different seed re-enters real time for the new ring; once per pump the clock is pulled
  back to `Date.now()` if it has drifted more than 0.25 s (hidden tab, dropped ticks).
- Ticks never read the real clock; only `enterRealTime` and `syncRingClock` are given a
  `nowMs`. So a replay that records those values is deterministic (tested). The crash replay
  needs no change: it records `timeS` and the scale, and `timeS` advances by `dt * scale` in
  both modes.

## `free` mode is unchanged

`clock.test.ts` is untouched and passes. `free` is the default; nothing enters `real` unless
main sends `setClockMode`. Benches create worlds and pass explicit times, so no baseline
moves. The only cost in `free` is one field test per tick in `advanceClock`.

## Clock readers in `packages/sim`

Given a time by their caller (pure; the page passes ring time in #5070): `upcoming/`
(`upcomingEvents`), `signal-fires/log.ts`, `lap/tracker.ts`, `vista-hunts/check.ts`,
`field-notes/facts.ts`, `atlas/`, `weather-terminator/field.ts`, `thermals/field.ts`.

Read `world.clock.timeS` themselves, in other tasks' folders, **not moved here** (issue
#5080 lists each with a suggestion): `ecology/state.ts`, `journal/state.ts`,
`markings/state.ts`, `cairns/state.ts`, `echo-stones/state.ts`, `artifacts/state.ts`,
`gear/system.ts`, `transit/relay.ts`, `transit/state.ts`, `survival/system.ts`,
`agent-api/observe.ts`. They were left because the stamped ones are saved: moving them to
ring time changes the scale of saved timestamps (small numbers today, about 3e7 in ring
time) and each store needs a choice about old saves.

Correctly on the time on show (`timeS`), no change wanted: `fauna/state.ts` (season phase
drawn), `system-space/*`, `survey/system.ts`, `core/world.ts` (spin), `replay/*`, the view
snapshot and `view.timeS` in `worker.ts`.

Moved: none inside `packages/sim` needed moving in the folders this task owns.

## Numbers

- Float64 at 3e7 s resolves about 4 ns, so ticked ring time drifts under 1 ms an hour; the
  0.25 s pull-back covers the rest.
- Tests: `src/clock/real-time.test.ts` (16), `src/clock/worker-real-time.test.ts` (4),
  `src/clock/clock.test.ts` (7, untouched).

## Left for later

- #5080: the readers above.
- Shared worlds (M4): the server's clock as the authority; `syncRingClock` is the hook.
