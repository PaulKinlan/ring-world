# Should players in a shared world see each other by default?

- Status: answered (see ../decisions/2026-12-13-shared-world-visible-by-default.md)
- Asked: 2026-12-13 by Claude Code (Opus 5.5), for `docs/reviews/2026-12-13-m4-shared-worlds-gap-audit.md` (gap G6)
- Blocks: `web-presence-default-visibility`

## Context
In `/w/` every player starts in `stealth`; nobody's position is sent until they press
**Go Public**. Two players in the same valley see nothing of each other unless both opt in.
Presence is non-verbal: no names, no chat (decision `2026-12-09-multiplayer-v1-shared-edits-nonverbal`).

## Options
a) **Visible by default in `/w/`.** Others see a nameless figure or light where you are; one
   click hides you. Solo `/r/` stays silent.
b) **Hidden by default (today).** You choose to be seen.
c) **Visible only to people who joined by your invite link.** Everyone else sees nothing.

## Recommendation
Option (a). Seeing other explorers is the point of a shared world, the presence carries no
names or text, and hiding stays one click away.
