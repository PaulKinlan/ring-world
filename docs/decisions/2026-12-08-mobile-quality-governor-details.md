# Mobile quality tier: how the governor reads frame rate and how it is switched on

- Status: proposed
- Date: 2026-12-08
- Decided by: Claude Code (Opus 5.5), task mobile-quality-tier (#379); for Paul to accept

## Context

`docs/tasks/mobile-quality-tier.md` asks for a resolution governor that steps down when the
p95 frame interval over 2 s is above 20 ms and up when it stays under 14 ms for 5 s, on
phones only. Building it showed four gaps in that rule:

1. The main thread only sees `render.interval` as the render worker's histogram summary,
   every 5 s (obs `HIST_FLUSH_MS`), not per frame.
2. On a 60 Hz screen frames never come faster than 16.7 ms, so "under 14 ms" never holds and
   the scale could never climb back after one slow moment.
3. The first window after boot holds shader compiles and tile loads (p95 150 to 230 ms in
   emulation), which would step a healthy phone down for nothing.
4. Flag files only run when their flag is on, but phones must get this without a flag.

## Decision

1. The governor takes windows (p95, span). It steps down when the windows covering the last
   2 s or more average above 20 ms, so on the real 5 s feed it reacts within one window.
2. The step-up threshold is the larger of 14 ms and 1.1 display refresh intervals; the
   refresh interval is measured from 30 main-thread animation frames at start. A step up
   whose next step is down is a failed probe: no step up for 30 s, doubling each failure up
   to 5 minutes, so a phone on the edge settles instead of hunting.
3. The first window after start or after the tab was hidden only starts the clock; windows
   with fewer than 10 frames count as a pause and reset the measure.
4. `mobile-quality-tier` is in `SKELETON_DEFAULT_FLAGS` and checks `(pointer: coarse)`
   itself: desktops are untouched, `?flags=mobile-quality-tier` forces it on anywhere and
   `?flags=no-mobile-quality-tier` turns it off. The governor's lever is the `dpr` field of
   the options `startApp` was given (it reads it on every resize), so `app.ts` is unchanged.

## Consequences

- The governor reacts in about 5 s, not 2 s. A faster feed needs the render worker to
  report `render.interval` more often (a render change, not done here).
- When `render-hifi-integration` adds a `phone` tier, the governor should move into that
  tier's scale control and the `dpr` lever goes away.
