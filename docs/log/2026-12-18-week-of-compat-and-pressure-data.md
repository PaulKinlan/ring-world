# 2026-12-18: a week of compatibility-mode and compute-pressure data

Tool: Claude Code (Opus 5.5), thread "Plan and schedule all W and G ideas", on a
reminder set on 2026-12-11.

## Why

Two ideas were built to record first and act later:

- W10 (design 50): `compat-request` has been on by default since 2026-12-11. Choice RM1,
  build a WebGPU compatibility level, waited for a week of data.
- W5 (design 45): `web-pressure-signal` has recorded since 2026-12-11 (decision
  `2026-12-11-pressure-recording-on-by-default`). Task #4903 (`web-pressure-governor`)
  waits for that data to show whether pressure warns of slow frames before they happen.

## What was read

Production, through the admin API (`pnpm -s logs ... --remote`), human sessions only,
`--since 7d`, read 2026-12-18 10:00 UTC. Records arrived from 2026-12-14 to 2026-12-17.

## W10: compatibility mode

- 12 sessions failed to get any WebGPU adapter (`render.fatal` no-adapter: 15 sessions;
  12 reached the probe).
- In all 12 the compatibility request also found **no adapter**. `found`, `compatOnly`
  and `core` were false in every event.
- So compatibility mode would have rescued **0** visitors this week. Every failure was a
  browser with no WebGPU at all, which no renderer change can fix.

## W5: compute pressure

- 25 desktop sessions recorded pressure, all from the `cpu` source (Chrome exposes no
  `thermals`).
- Pressure moves almost only in the first 1 to 8 seconds of a visit (loading), often
  through all four states, then settles at nominal or fair.
- Per-second pressure rows and per-session frame-time histograms were empty in D1 (they
  go to Analytics Engine, which samples), so the comparison used the per-session slow
  frame list (`pnpm logs slow`: long animation frames over 25 ms) against the pressure
  change events.
- 16 sessions had both. In **all 16** the first slow frame came at the same second as,
  or before, the first `serious` or `critical` reading (up to 37 s before). Pressure led
  slow frames in **none**.
- Only 4 of 25 sessions had slow frames more than 10 s after pressure had settled.

## Reading of it

- A compatibility level would cost the work in `docs/perf/2026-12-compat-audit.md`
  (two S, two M and one S task) and rescue nobody seen so far.
- Pressure reports the load spike the game already sees; it does not warn ahead of it.
  The rule in design 45 would step quality down after the stutter, not before.
- Both samples are small (12 and 25 sessions over four days of traffic).

The choices are in `docs/questions/2026-12-18-compat-level.md` and
`docs/questions/2026-12-18-pressure-governor.md`.
