# A new player's first ring is a small ring

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (11:25 UTC, chose "Small ring" on the card "Choose which ring a new player stands on first")

## Context
D1 was deferred until the classes could be stood on (decision `2026-12-07-first-ring-by-eye`).
M1 put all five presets on arcward.app. The card offered Small (recommended), Great, Orbital,
and "Tuned or Bishop", with a link to stand on each
(`demos/m1-stand-on-the-ring/README.md`). The recommendation's reason: on a small ring the
ground visibly curves up and the arch fills the sky, so the idea of the game is clear in the
first ten seconds; at great-ring scale the ground looks flat and the arch is a thin line.

## Decision
The first ring a new player stands on is of the `small` class.

## Consequences
- Arriving at the home page (`/`), or by a link that cannot be read, gives a random ring
  name forced to `class=small` (`FIRST_RING_CLASS` in `apps/web/src/app.ts`). A class in the
  link wins.
- A named ring (`/r/<name>`) keeps the class its name gives it, so shared links do not
  change. "New world" still draws from every class.
- Onboarding (design 31) and the M1.5 visual work judge the first impression on a small
  ring: benchmark and screenshot scenes for first-view quality should include one.
- The great ring stays the long-term flagship (fast travel, 13); it is a place players
  reach or are linked to, not where they start.
- This replaces `2026-12-07-first-ring-by-eye`, whose rule "nothing may assume a default
  class" ends here.
