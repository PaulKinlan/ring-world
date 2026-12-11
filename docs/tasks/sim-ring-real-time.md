---
id: sim-ring-real-time
title: "Ring time from the real clock, with pause, speed and jump as a viewing offset"
milestone: ideas
wave: 27
package: packages/sim
owns:
  - packages/sim/src/clock/**
depends_on: []
critical_path: false
size: M
design: [61-ring-time.md, 46-the-ring-keeps-time.md]
---

## Goal

The sim's clock has two parts: ring time, which is a fixed function of the real clock and
the ring, and a viewing offset that pause, speed and jump act on. Everything that counts
reads ring time. With the option off, the clock behaves exactly as today.

Decision `2026-12-11-ring-time-is-real-time`. Flag-only (`?flags=ring-real-time`) until
Paul has tried it.

## Consumes

`Clock`, `setTime`, `setTimeScale`, `advanceClock` in `packages/sim/src/clock`; the ring
spec's seed and day length; every reader of the clock in `packages/sim` (list them in the
log).

## Produces

- `ringTimeS(spec, nowMs): number`: pure; epoch 2026-01-01T00:00:00Z; per-ring offset from
  the seed.
- The clock gains `mode: 'free' | 'real'`. In `real`, `timeS` is ring time plus the viewing
  offset; `ringNowS` is always ring time; `previewing` says whether the offset is non-zero.
  `returnToNow()` clears the offset.
- Readers that count (upcoming events, signal fires, lap times, vista checks, journeys when
  they exist) use `ringNowS`. If a reader lives in another task's folder and has no way to
  be given the time, open an issue for it and list it; do not edit it here.
- If a new sim message is needed for `returnToNow` or the mode, add it in an additive
  `contract` pull request first.

## Steps

1. Tests first: `free` mode is unchanged (existing clock tests pass untouched); in `real`
   mode two clocks created at different moments agree on ring time; pausing does not stop
   `ringNowS`; `returnToNow` restores `timeS === ringNowS`; replay with a recorded `nowMs`
   is deterministic.
2. The function and the mode.
3. Move the counting readers that live in `packages/sim` to `ringNowS`.

## Definition of done

Tests pass; no bench baseline moves (benches pass an explicit time); the list of clock
readers and which were moved is in the log.

## Out of scope

Boot, links, the Time panel and the flag (`web-ring-real-time`); the server's clock as the
authority in shared worlds (M4).
