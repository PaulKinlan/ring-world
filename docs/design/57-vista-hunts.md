# 57. Vista hunts (idea G7)

Status: **proposed design; built behind `?flags=vista-hunts` (off by default): generator #4943, photo check #4944, card and postcard #4945. Not yet seen on a real GPU.** Idea G7 of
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

## As built (2026-12-11, `worldgen-vista-hunt`)

- `vistaHunt(ctx, dateUTC, light)` in `packages/worldgen/src/vista-hunts`. The light functions are passed in by the caller (`import * as light from '@arcward/light'`): worldgen and light are both layer 4 and may not import each other. The sim, which depends on both, is where it is called.
- Six templates, as data: the star going dark, the arch in still water, first light, the star at its height, the night watch, the last light. Each is a light phase, a subject to frame (the star or the arch) and the kinds of place that fit.
- The window is a range of the place's own local day and comes round every day, because the game clock belongs to the session and can be moved. "This afternoon" means the ring's afternoon.
- The player stands at the place (within the tolerance) and frames the star or the arch. Standing there is what makes it the right waterfall.
- The clue names the province and the kind of place. The feature's own name is not in the text (worldgen cannot reach `packages/address`); the hunt carries its name seed so the interface can show it.
- If no template fits, the hunt is the star at its height over any feature in reach, or over the landing ground. Templates are dealt in shuffled blocks of six, so two days running never ask for the same one.
- A hunt is only set where some spot within the allowed distance has a clear view of the subject (ground within 400 m does not hide it). The generator and the photo check share one sight-line function.
- `checkVista(hunt, pose, fovDeg, timeS, world)` in `packages/sim/src/vista-hunts` answers `solved`, or the first thing missing: `place`, `time`, `framing`, `blocked`. `dailyVistaHunt(ctx, dateUTC)` there is the generator with the real light bound in.
- On the page (`apps/web/src/vista-hunts`, `?flags=vista-hunts`): a card with the day's clue, the plainer clue on request, a hint line that follows the camera in photo mode, "Take the hunt photo", and the last week's hunts. A solve saves a stamped postcard and a pinned journal entry. Solved hunts are kept per ring in the browser.
- A photo counts only if the game clock ran by itself into the window. A window reached by photo mode's scrubber, a timelapse or a link is a preview; the next time it comes round, it counts.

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
