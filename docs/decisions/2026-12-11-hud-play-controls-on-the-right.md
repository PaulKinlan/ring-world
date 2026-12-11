# HUD: play controls together on the right

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul (decision card in the playtest feedback thread, the recommended option)

## Context
A first-time player found that Dig, Draw and Build (Tools dock, top right) open their panels
in the left column, the whole screen away, and asked for related controls to sit together
(`docs/reviews/2026-12-11-first-time-player-feedback.md`, issue #4827). Options were: play
controls together on the right; play controls together on the left (world panel moves right);
or keep places and only open tool panels under the Tools dock.

## Decision
Play controls live together on the right: Walk / Fly / Craft move under the Tools dock, and
each tool's panel (Stamp Kit, Builder Kit, Dig brush HUD) opens directly below them. World
information (Ring, Time, Journal, hints) stays in the left column.

## Consequences
- General rule for the HUD: a panel opens next to the control that opened it.
- Columns must fit the viewport; panels scroll inside rather than run off screen.
- Phone layout (menu sheet) is unaffected unless the change makes it simpler.
