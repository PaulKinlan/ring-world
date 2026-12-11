---
id: web-ring-real-time
title: "Open every ring at now; link time and the Time panel become previews with Return to now"
milestone: ideas
wave: 27
package: apps/web
owns:
  - apps/web/src/ring-real-time/**
depends_on: [sim-ring-real-time]
critical_path: false
size: M
design: [61-ring-time.md, 31-onboarding.md]
---

## Goal

With `?flags=ring-real-time`, a ring opens at its real time. A time in the link, the Time
panel's controls and photo mode's time dial show a preview, clearly marked, that one press
of "Return to now" leaves. Reloading never changes when an upcoming event happens.

Decision `2026-12-11-ring-time-is-real-time`. Flag-only until Paul has tried it; then it
goes on by default without another card unless something looks wrong.

## Consumes

The clock's `real` mode, `previewing` and `returnToNow` from `sim-ring-real-time`; the boot
path that sets time from the address (`apps/web/src/app.ts`, through its existing options
or a small pull request to its owner); the Time panel; `apps/web/src/upcoming`;
`apps/web/src/first-light`.

## Produces

- Boot in `real` mode when the flag is on; the address's `t` becomes the viewing offset.
- A "Previewing another time" mark with "Return to now", shown whenever `previewing`.
- The Upcoming panel shows real local times that survive a reload, and drops its "when
  time runs again" wording in this mode.
- Flag file `apps/web/src/flags/web-ring-real-time.ts` registering `ring-real-time`.

## Steps

1. Tests first: with the flag off nothing changes; with it on, two loads a minute apart
   show the same real time for the next eclipse; a link with `t` opens previewing; "Return
   to now" clears it and the address no longer carries the preview.
2. Build; check on the preview URL with `?flags=ring-real-time,ring-alerts`.
3. Comment on #5052 with the result so it can close.

## Definition of done

Tests pass; the reload check is recorded in the log with screenshots; #5052 is closed or
says what remains.

## Out of scope

Notifications (#4906, #4907); turning the flag on by default (a one-line follow-up after
Paul has tried it).
