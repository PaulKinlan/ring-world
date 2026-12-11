# 2026-12-11: sim-seed-carrying (#4940, idea G6 seed carrying)

Tool: Claude Code (Fable 5.2), thread "Build seed carrying". Task file
`docs/tasks/sim-seed-carrying.md`, design `docs/design/56-seed-carrying.md`.

## What I did

New folder `packages/sim/src/seeds/`, exported from `@arcward/sim`:

- `RingSeedLog(ctx)`: one ring's seed pouch and planting records. Pure and deterministic:
  every call takes the time, nothing reads a clock or ticks.
  - `findSeedSource(at, nowS)`: the nearest tree within 4 m, wild (`placePlants`) or planted
    (`grovePlants`), with whether it is mature. This is the targeting the gather prompt uses;
    the survey ray does not hit plants today, so the module looks plants up by position.
  - `gatherSeeds(target, nowS)`: looks the plant up again, refuses a plant that is still
    growing or a full pouch, adds 3 seeds.
  - `plantSeeds(speciesIndex, pos, nowS, author)`: one seed, one planting record, with the
    refusals listed in design 56 "As built".
  - `removePlanting(id, author)`: planter only (SC3).
  - `plantings()`, `pouch()`, `plantingReadout(id, nowS)`, `readouts(nowS)`,
    `surveyPlanting(at, nowS)`.
  - `exportSnapshot()` / `importSnapshot()`: a JSON-safe save. Plants are stored by content
    id, so a save survives the species list changing; a plant the game no longer has is
    dropped and the rest kept. A snapshot with any unknown field is refused whole.
- `replaySeedOps(log, ops)`: recorded calls as data, applied in order.

## Choices I made

- The pouch is not the survival pack (`packages/sim/src/inventory`). The pack only exists
  with `?flags=survival`, its item catalog is a fixed list in another task's files, and seed
  carrying should work on a plain walk. If survival later wants seeds as pack items, the
  pouch can be shown inside the pack by the page.
- "On rock" is refused for every plant, although some species root in rock when wild: the
  task asks for it, and a seed on bare rock is a clear rule to learn.
- Time is whatever the caller passes. The page must pass `ringNowS` (design 61), not the
  previewed clock; with `ring-real-time` off there is only the game clock, and a grove then
  ages with it (so scrubbing the Time panel grows it, which is useful for trying it).
- Limits: 3 plantings per author per 24 hours, 32 m apart, 256 records a ring.

## Checked

15 tests in `packages/sim/src/seeds/seeds.test.ts` (1.7 s): seeds only from mature plants
(a planted sapling gives none, the same plant half a year on does); planting under water and
on rock refused with the reason; spacing and daily limit; planter-only removal; readout;
reload through JSON; replay of the same ops; 14 kinds of damaged snapshot change nothing.

## Left unfinished

- Not wired into the sim worker: no message carries gather or plant yet. The page task
  (#4942) owns `apps/web/src/seed-carrying/**` and can run a `RingSeedLog` on the page, as
  signal fires and vista hunts do; a worker message would be a `packages/core` contract.
- Nothing sent to shared worlds (waits on #4859).
