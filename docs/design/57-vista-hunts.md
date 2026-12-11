# 57. Vista hunts (idea G7)

Status: **proposed design, nothing built.** Idea G7 of
`docs/reviews/2026-12-11-gap-audit-and-ideas.md`. Paul asked for every idea to be planned
and scheduled (`docs/decisions/2026-12-11-all-ideas-planned-and-scheduled.md`). Written by
Claude Code (Fable 5.2) on 2026-12-11. When it is built is in
`docs/plan/2026-12-11-ideas-schedule.md`.

## What the player gets

Each day a card sets a photograph to find: "The star goes dark above a waterfall somewhere in the Amber Reach, this afternoon." Work out where and when, get there, frame it, take it. The postcard is stamped as the day's vista. Some hunts take ten minutes and some take planning.

## How it works

- A hunt is generated, and always solvable. For a ring and a day, the generator picks a template (an eclipse over a waterfall; the arch reflected in still water; first light through a canyon; a starwell lit at noon), then searches the ring's notable features and the light function for a real place and time window where it holds.
- The clue names a province and a kind of place and a time window, never coordinates. A second, plainer clue can be asked for.
- Taking the photo checks the facts: the feature is in the frame, the event is under way, the camera is within the allowed distance. The check uses the pose and the time, so it cannot be fooled by pointing at the wrong waterfall.
- It needs only things that exist today: notable features, the light functions, photo mode, postcards. With the Living Ring on, templates can add weather and animals.
- On the ring of the day (design 51) the day's hunt is the same for everyone.

## What it builds on (checked on `main` at `4ae639e`)

- `packages/worldgen/src/features` (notable features, ranked).
- `packages/light` (eclipses and star position as functions of time), `apps/web/src/eclipse-watch`.
- `apps/web/src/photo-mode`, `postcard`.

## Limits and risks

- A hunt far from the player on a big ring is a long trip. The generator prefers places within a stated travel time of a common start, and big rings get hunts that span days.
- Templates can feel repetitive. Start with six, and add to them over time.

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| VH1 | One hunt a day per ring, or per player | Per ring per day, so players on the same ring share it |
| VH2 | Missed days | Past hunts stay open for a week; no streaks |

## Flag and tasks

Flag: `?flags=vista-hunts`. 3 tasks, one issue each.

| Task | Package | Size | Group | What |
| --- | --- | --- | --- | --- |
| `worldgen-vista-hunt` | `packages/worldgen` | M | 1 | Generate a solvable vista hunt for a ring and a day |
| `sim-vista-check` | `packages/sim` | S | 1 | Does this photo solve the hunt? |
| `web-vista-hunts` | `apps/web` | M | 1 | The day's hunt card, clues, and the stamped postcard |

## When

Group 1, "now": needs nothing that is not already on the default page. Tasks in an earlier group can start earlier, as the table shows.
