# Rivers cannot be dammed or diverted at first; regional dams later

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul

## Context
Choice WA3 in `docs/design/35-water.md`: whether players can dam or divert generated rivers.

## Decision
At first, generated rivers keep their course and level; dug channels and moats fill from them. Dams and diversions limited to one region come later.

## Consequences
- No change to a river propagates downstream across regions.
- A channel between two points of one river is still water at the lower level with a cascade at the upper end until regional dams arrive.
