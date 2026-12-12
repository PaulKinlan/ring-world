# 56. Seed carrying (idea G6)

Status: **being built behind `?flags=seed-carrying`** (see "As built" below). Idea G6 of
`docs/reviews/2026-12-11-gap-audit-and-ideas.md`. Paul asked for every idea to be planned
and scheduled (`docs/decisions/2026-12-11-all-ideas-planned-and-scheduled.md`). Written by
Claude Code (Fable 5.2) on 2026-12-11. When it is built is in
`docs/plan/2026-12-11-ideas-schedule.md`.

## What the player gets

Pocket the seeds of a red-leaved tree in one province, carry them a thousand kilometres, and plant them by a river. Come back in a week and there is a stand of saplings; in a month a grove; in a season a red patch you can find on the arch. Plant them in the wrong climate and they fail, which teaches you the ring.

## How it works

- A planting is a record: which lineage, where, when. How big the grove is now is a function of time since planting and of how well the place suits the lineage, using the climate fields (rain, temperature, wetness) and the lineage's tolerances that the tree of life already defines. Nothing ticks.
- A grove that suits its place spreads outward to a limit over a few real weeks. One that does not stays stunted or dies back, and the survey tool says why.
- The plants are placed by the same placement code as native plants, as an overlay on top of the generated cover.
- A large enough grove tints the overview, so it shows on the arch.
- Seeds are inventory items gathered from mature plants with the survey tool.
- Shared (M4): plantings in a public world go through shared edits. Limits keep it from becoming vandalism: a few plantings per player per day, a largest size per grove, and no planting inside another player's claim.

## What it builds on (checked on `main` at `4ae639e`)

- `packages/worldgen/src/life`, tree of life, `ecology` and the plants placement code.
- Climate fields (`/climate.md`, PR 347).
- `packages/sim/src/inventory`, `survey`.
- `worldgen-overview-plants`: plant cover on the arch.

## Limits and risks

- Needs the Living Ring on by default (#4853), or groves would be planted in a world without the plants they are made of.
- Player-made cover must never change the generated world for others outside shared edits; it is always an overlay keyed by its record.
- Introduced species taking over a province would be interesting but is not designed here; groves have a hard size limit.

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| SC1 | Growth speed | Saplings in a real week, full grove in about a month |
| SC2 | Can groves spread on their own without limit | No. A hard limit per planting |
| SC3 | Can a grove be removed | By its planter at any time; by others only with shared-world rules |

## Flag and tasks

Flag: `?flags=seed-carrying`. 4 tasks, one issue each.

| Task | Package | Size | Group | What |
| --- | --- | --- | --- | --- |
| `worldgen-planted-groves` | `packages/worldgen` | M | 2 | Groves from planting records: fit, growth and placement |
| `sim-seed-carrying` | `packages/sim` | M | 2 | Gather seeds, carry them, plant them |
| `render-planted-groves-arch` | `packages/worldgen` | S | 2 | Large groves tint the arch |
| `web-seed-carrying` | `apps/web` | S | 2 | Seed pouch, planting prompt and grove notes |

## As built

`worldgen-planted-groves` (#4939, 2026-12-11), in `packages/worldgen/src/groves/`:

- A lineage is a plant species from `plantSpecies()`. Its comfort bands for temperature and
  wetness are measured from where it grows wild on the ring it is planted on.
- Fit is the lowest of: ground (under water, wrong material), slope, altitude, temperature,
  wetness. The lowest one is the "limiting factor" the survey tool names.
- A planting's time is ring time (`ringTimeS`, design 61), never the previewed clock.
- SC1 as defaulted: saplings at 7 days, size limit at 30 days, each plant full size 30 days
  after the grove's edge reaches it. SC2: the hard limit is a 96 m radius (about 200 trees).
  A fit under 0.25 sprouts and dies back within 30 days.
- Only trees are placed. A tile carries at most 208 grove plants (the 0.3 ms budget).

`sim-seed-carrying` (#4940, 2026-12-11), in `packages/sim/src/seeds/` (`RingSeedLog`):

- Seeds come from the nearest tree within 4 m, wild or planted, and only when it is mature
  (at least 70% of full size; wild trees always are). One gathering gives 3 seeds.
- The seed pouch is its own small store (12 seeds a plant, 36 in all), not the survival
  pack, so seed carrying works without `?flags=survival`.
- Planting uses one seed. It is refused with a reason under water, on bare rock or
  foundation, on ground the plant never roots in, within 32 m of another planting, after 3
  plantings by the same author in 24 hours, or past 256 records on a ring. A place the plant
  only dislikes is accepted, and the grove fails in its own time.
- The survey readout for a planting gives fit, limiting factor, age, stage and radius.
- Records are local only. The author is a label (`local`), not an identity: nothing is sent
  to a shared world until the identity work (#4859, design 40) is done.

`render-planted-groves-arch` (#4941, 2026-12-11), in `packages/worldgen/src/groves/overview.ts`:

- `groveOverviewPatches(ctx, overview, plantings, timeS)` returns a patch list (texel, new
  bytes, old bytes); `applyGrovesToOverview` writes it into the overview in place and
  `undoGroveOverviewPatches` takes it out. The overview is never rebuilt.
- To scale, a grove only shows where texels are metres across (cylinder worlds). On a ring a
  texel is kilometres across, so a full-grown grove also marks its one texel, not to scale
  (decision `2026-12-11-groves-mark-the-arch`, accepted by Paul 2026-12-12, question
  `docs/questions/2026-12-11-groves-on-the-arch.md`).

`web-seed-carrying` (#4942, 2026-12-11), in `apps/web/src/seed-carrying/`, flag `seed-carrying`:

- A "Seeds" panel: a gather prompt beside a full-grown tree, the seed pouch with a "Plant
  here" button for each seed that would be accepted where the player stands (a reason is
  shown when none would), and the player's groves with stage, age, how each is doing, a way
  marker and a remove button.
- Grove age is ring time (design 61). The game's time controls do not age a grove. The panel
  can show the list as it will be in a week, a month or a season.
- Plantings are kept in the browser, per ring (`arcward.seed-carrying.v1:<ring key>`), and
  travel in the world file.
- Not yet drawn in the world or on the arch: the render worker cannot see the plantings.
  Tasks `contract-planted-groves` and `render-planted-groves-world` do that.

## When

Group 2, "with the Living Ring": starts when M3 is on by default (issue #4853). Tasks in an earlier group can start earlier, as the table shows.
