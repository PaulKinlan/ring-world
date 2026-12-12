# 58. Follow the migration (idea G8)

Status: **built behind `?flags=follow-migration`, off by default** (see "As built"). Paul has not tried it yet. Idea G8 of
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

## As built

### Journeys (`worldgen-migration-journeys`, #4946)

`packages/worldgen/src/journeys`. `migrationJourneys(ctx, year, { near })` gives one or two
journeys near a place; `herdAt(journey, timeS)` says where the herd is. Log:
`docs/log/2026-12-11-worldgen-migration-journeys.md`.

- **A year is short.** One cycle of seasons is 8 to 32 real hours on the preset rings (the code
  allows 6 to 96). So a journey is an evening to a day and a half, with 4 to 6 stages; each
  stage window is 45 minutes to about 2.5 hours. This answers the "weekend or a month" question
  under Limits: neither, unless a journey is made to span several years.
- **The herd is a rule, not animals.** A journey is planned on the ring's ecology grid as
  generated, with the season of the time asked about, so it is the same for everyone and does
  not change with play. The herd waits at each stage for its whole window and walks straight to
  the next in between, at about 1.2 m/s. Legs go with the seasonal flow and may cross water.
- **Stages** are notable features where there are any. Kinds: `wintering`, `crossing`, `pass`,
  `gathering`, `summer-grounds`, `winter-refuge`.
- **Where.** Journeys start within 40 km of the place asked for (the player's place in the sim).
  A ring whose land is further away than that has none there.
- **Next year** the same lineage goes again from the same wintering ground.

### Following a journey (`sim-migration-journey`, #4947)

`packages/sim/src/journeys`. `JourneyTracker` holds the journeys on offer and the one joined.
Log: `docs/log/2026-12-11-sim-migration-journey.md`.

- A stage is **witnessed** when the player is within 2 km of the herd at any moment inside the
  stage's window. Once per stage; any way of being there counts.
- One journey at a time. Joining late leaves the earlier stages unwitnessed.
- The journey is finished when its last stage is witnessed or its year ends, and stays joined
  for its last page until the player leaves it. Past journeys are kept as records.
- Time is ring time, never the previewed time of day.
- A witnessed stage becomes a pinned journal entry at the stage's place (a `landmark` until the
  journal has a kind for journeys).
- The saved state holds the whole joined journey, so a reload or a later change to the
  generator cannot move it.

### The page (`web-follow-migration`, #4948)

`apps/web/src/follow-migration`, flag file `apps/web/src/flags/web-follow-migration.ts`.
Log: `docs/log/2026-12-11-web-follow-migration.md`.

- A card at the top centre, not a page inside the journal (the journal has no kind for
  journeys yet, #5115). "Follow a migration" finds the herds near the player when asked, in
  idle time; "Join" follows one.
- While following: how far and which way the herd is, the stage under way or next, and a
  folded list of all stages with their windows. Windows are local clock times when the ring
  keeps real time (`ring-real-time`), and "in 2 h" otherwise.
- The herd and the next stage are labels placed on the screen where those places are, so a far
  herd's label is on the arch. No renderer change.
- A stage you are there for becomes a pinned journal page. The journey ends on a last page with
  a postcard offer.
- Saved per ring as `arcward.follow-migration.v1:<ring>` and registered in the save registry.
- The offer is asked for again at the end of the ring year, an hour after finding nothing, or
  25 km from where it was made.

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| FM1 | Real time or speeded up | Real time on the ring's calendar: one journey is one ring year, 8 to 32 real hours on the preset rings (decided, `docs/decisions/2026-12-12-migration-journeys-last-one-ring-year.md`) |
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
