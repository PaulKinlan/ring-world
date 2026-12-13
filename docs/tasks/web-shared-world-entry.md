---
id: web-shared-world-entry
title: "A clear way from the default page into the shared world"
milestone: M4
wave: 46
package: apps/web
owns:
  - apps/web/src/shared-world/entry.ts             # new
  - apps/web/src/live-presence/boot.ts             # the pill's join control only
  - apps/web/src/shared-directory/**
depends_on: [web-shared-worlds-bundle]
critical_path: true
size: M
design: [22-multiplayer.md, 31-onboarding.md, 67-ui-house-style.md]
---

## Goal

Gap G5. Shape set by Paul's answer to `docs/questions/2026-12-13-shared-world-entry.md`.
Paul chose option (a) on 2026-12-13 (decision `2026-12-13-shared-world-solo-by-default`): `/` stays solo; a visible "Explore with others" control moves the
player to the same place and time in `/w/` (same ring, region, coordinates, look), showing how
many explorers are on this ring from `/_/w/directory`, with one click back to solo.

## Steps

1. Do not start until the question is answered (or build option (a) behind a flag if Paul has
   not answered when the dependency merges).
2. Tests first: the switch keeps place, look and time; the count comes from the directory and
   hides when zero or unavailable; keyboard and screen reader reachable; `/r/` makes no
   directory request until the control is opened.

## Definition of done

Tests pass; `pnpm check` passes; screenshots at 1440 and phone landscape in the log;
`/` boot cost unchanged.
