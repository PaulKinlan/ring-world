# 53. First lap (idea G3)

Status: **proposed design, nothing built.** Idea G3 of
`docs/reviews/2026-12-11-gap-audit-and-ideas.md`. Paul asked for every idea to be planned
and scheduled (`docs/decisions/2026-12-11-all-ideas-planned-and-scheduled.md`). Written by
Claude Code (Fable 5.2) on 2026-12-11. When it is built is in
`docs/plan/2026-12-11-ideas-schedule.md`.

## What the player gets

On a small ring or a cylinder, set down a lap cairn and set off spinward. The cairn shows as your own marker on the arch behind you, climbs overhead as you go, and then comes down the arch ahead of you. You walk back into it from the other side. The journal records your first lap of a world.

## How it works

- A lap is tracked as the total angle travelled around the ring from the lap cairn, with direction. A lap is complete when that total passes a full turn and the player is back within 50 m of the cairn. Doubling back does not count twice.
- The marker on the arch uses the lights the arch already draws for cairns and beacons, in its own colour.
- The HUD shows a thin ring with a dot for you and a dot for the cairn, the fraction done, and the distance left.
- Laps are recorded by how they were made: on foot, by glider, by craft. A lap on foot is the honour; the others are quicker ways to see the idea.
- The first task works out the real time a lap takes on each preset, on foot and by craft, and the design is adjusted so that at least one ring offers a lap on foot in a single sitting or a few. If the smallest ring is still days on foot, the feature leads with cylinders and craft laps and says so.
- It uses only things that exist, so it is one of the cheapest ways to give a new player a goal.

## What it builds on (checked on `main` at `4ae639e`)

- `packages/sim/src/cairns`, `packages/sim/src/journal` (the odometer), `sky-arch-beacons`.
- Decision `2026-12-07-first-ring-by-eye` (the small ring first) and design 36 (cylinders).

## Limits and risks

- Scale: even a small ring may be a very long walk. Step one measures it before anything is built.
- A long walk needs things to find on the way; notable features and vista hunts (design 57) supply them.

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| FL1 | What counts as a lap | Any travel completes a lap; the journal records how |
| FL2 | A shared board of first laps | Later, with shared worlds |

## Flag and tasks

Flag: `?flags=first-lap`. 2 tasks, one issue each.

| Task | Package | Size | Group | What |
| --- | --- | --- | --- | --- |
| `sim-first-lap` | `packages/sim` | S | 1 | Track a lap of the ring from a lap cairn |
| `web-first-lap` | `apps/web` | M | 1 | The lap cairn, its marker on the arch and the lap HUD |

## When

Group 1, "now": needs nothing that is not already on the default page. Tasks in an earlier group can start earlier, as the table shows.
