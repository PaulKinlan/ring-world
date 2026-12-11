# 58. Follow the migration (idea G8)

Status: **proposed design, nothing built.** Idea G8 of
`docs/reviews/2026-12-11-gap-audit-and-ideas.md`. Paul asked for every idea to be planned
and scheduled (`docs/decisions/2026-12-11-all-ideas-planned-and-scheduled.md`). Written by
Claude Code (Fable 5.2) on 2026-12-11. When it is built is in
`docs/plan/2026-12-11-ideas-schedule.md`.

## What the player gets

In spring the grazers leave the lowlands. Join them. The journal opens a journey with stages: the river crossing, the high pass, the summer grounds. Be with the herd at each one and the chapter fills in. Miss one and you can catch up down the trail. At the end there is a last page and a postcard, and next year they go again.

## How it works

- Migrations already exist as corridors and positions that are functions of the season. A journey is that data given a shape: the generator picks out named stages along a corridor where something worth seeing happens (a crossing, a pass, a gathering), with the time window the herd is there.
- Being "with the herd" means being within a couple of kilometres of it during a stage's window. The herd shows as a marker on the arch, so you can always find it.
- It runs in real time on the ring's own calendar, so a journey is something to come back to over days. The Upcoming list (design 46) says when the next stage is.
- It is watching, not hunting. Getting too close scatters animals with the behaviour that exists.
- One journey can be followed at a time. Joining late is fine; the earlier chapters stay empty until another year.

## What it builds on (checked on `main` at `4ae639e`)

- `packages/worldgen/src/ecology` (migration corridors), `packages/sim/src/fauna`, `packages/render/src/migration-flocks`.
- Decision `2026-12-08-seasons-and-migrations`.
- `packages/sim/src/journal`.

## Limits and risks

- Needs the Living Ring on by default (#4853).
- How long a season lasts in real time decides whether this is a weekend or a month; the first task reports it and the stage count is set from that.
- If herds are thin on screen at a stage, the moment falls flat. Stages are chosen where density is highest, and the render budget for fauna may need a short allowance there.

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| FM1 | Real time or speeded up | Real time on the ring's calendar |
| FM2 | How many journeys per ring | One or two per season, chosen for spectacle |

## Flag and tasks

Flag: `?flags=follow-migration`. 3 tasks, one issue each.

| Task | Package | Size | Group | What |
| --- | --- | --- | --- | --- |
| `worldgen-migration-journeys` | `packages/worldgen` | M | 2 | Turn migration corridors into journeys with named stages |
| `sim-migration-journey` | `packages/sim` | S | 2 | Join a journey and record the stages you were there for |
| `web-follow-migration` | `apps/web` | M | 2 | The journey page, the herd on the arch and the last-page postcard |

## When

Group 2, "with the Living Ring": starts when M3 is on by default (issue #4853). Tasks in an earlier group can start earlier, as the table shows.
