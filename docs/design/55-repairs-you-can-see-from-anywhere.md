# 55. Repairs you can see from anywhere (idea G5)

Status: **foundations built 2026-12-11** (contract #4933 PR 5129, worldgen faults #4934
PR 5138, fault-aware light #4935 PR 5151); no player-facing flag yet, nothing on screen.
Repairs themselves (#4936 to #4938) wait for M4 and identity (#4859). Idea G5 of
`docs/reviews/2026-12-11-gap-audit-and-ideas.md`. Paul asked for every idea to be planned
and scheduled (`docs/decisions/2026-12-11-all-ideas-planned-and-scheduled.md`). Written by
Claude Code (Fable 5.2) on 2026-12-11. When it is built is in
`docs/plan/2026-12-11-ideas-schedule.md`.

## What the player gets

The first ring is failing. A stretch of the arch is dark because its lights are dead; a shadow plate has stalled and one province has had no night for an age. Find the machinery, do the work, and the sky changes: the dark stretch lights, night returns to the province. Everyone on the ring sees it, and it stays. The biggest repairs need many hands.

## How it works

- Each ring gets a deterministic list of faults from its seed, class and tone: which light segments are dead, which plates are stalled, which transit lines are cut. A pristine ring has none; the failing first ring has several.
- The light a place gets is already a function of the ring and time. It gains one more input: the set of faults that have been repaired. Light stays a pure function, so the arch, the ground and the overview all agree with no special cases.
- A fault has a repair site in the world, at the foundation or a rim installation, reached by digging, caves or transit. Repairing is a sequence of actions at the site. Each fault needs an amount of work; small ones are one person's afternoon, great ones are a community's week.
- Single-player: repairs are stored in the player's own save of that ring.
- Shared (M4 to M5): the server keeps the work done on each fault and who contributed. When the total is reached the repair is permanent for that ring's public world, and everyone's sky changes at that moment.
- Transit repair (S4 in the survival design) is the same mechanism with a different effect.

## What it builds on (checked on `main` at `4ae639e`)

- `packages/light`: day, night, shadow squares, artificial light as functions.
- `packages/worldgen/src/lore`: generated ring histories.
- `packages/sim/src/transit`, `packages/sim/src/survival`: existing repair-like code to read first.
- Decision D8 `2026-12-07-tone-varies-per-ring`.

## Limits and risks

- It changes the light function's inputs, which is a core contract. The contract task is small and additive (no faults means today's behaviour).
- A permanent change to a public world is the largest shared write in the game. It needs identity (#4859) and a server that is the authority.
- If repairs make every ring pristine in the end, the failing mood is lost. Faults are sized so a ring keeps most of its scars for a long time.

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| RP1 | Can a repair be undone or sabotaged | No. Repairs are permanent |
| RP2 | Cost of a repair | Work and travel only for now; materials when survival exists |
| RP3 | Which rings have faults | Set by the ring's tone; the first ring has several |

## Flag and tasks

Flag: `?flags=ring-repairs`. 6 tasks, one issue each.

| Task | Package | Size | Group | What |
| --- | --- | --- | --- | --- |
| `contract-ring-faults` | `packages/core` | S | 2 | Faults and repairs as an optional input to the light function |
| `worldgen-ring-faults` | `packages/worldgen` | M | 2 | Generate each ring's faults and their repair sites |
| `light-ring-repairs` | `packages/light` | M | 2 | The light function honours faults and repairs |
| `sim-ring-repairs` | `packages/sim` | M | 3 | Repair sites, repair work and the player's own repairs |
| `collector-ring-repairs` | `apps/collector` | M | 3 | Shared repairs: many players' work adds up, and the result is permanent |
| `web-ring-repairs` | `apps/web` | S | 3 | Find, follow and do repairs; watch the sky change |

## When

Group 3, "with Shared Worlds": starts with M4 and needs server-issued identity (issue #4859). Tasks in an earlier group can start earlier, as the table shows.

## As built (experimental `?flags=pump-basin`, issue #5988, 2026-12-14)

- **Scope & flag:** Behind `?flags=pump-basin` (`stage: 'experimental'`, default off; bare `/` pays zero bytes and runs zero scans). Keeps `packages/core` unchanged while staging a future additive `'pump-station'` entry in `RingFaultKind` (`packages/core/src/ring-faults.ts`).
- **Published prototype slice:** Deterministic bounded basin on `amber-hollow` (`presets.small`, `condition: 'failing'`), framed by a fixed ridge overlook camera above an elevated safe repair pad overlooking a dry sloped channel (`relS in [-64, +24]`) draining into a closed catchment bowl (`bedMinM = refDatumH - 3.4 m`, `maxLevelM = refDatumH - 0.95 m`, max depth `2.45 m`). Capped to `<= 12` level-0 tiles / `<= 3,072` grid cells (`[centerAbsS ± 96 m, centerU ± 64 m]`); neighbouring basins and outside ground/water remain bit-identical.
- **Authoritative water & clock semantics (`#5052`):** Both `@arcward/sim` (`activeWater` -> `water/system.ts` -> `water/controller.ts` `'dry' -> 'walk' -> 'wade' -> 'swim'`) and `@arcward/web` tile patches (`TerrainPass.preloadTile` + `WaterPass.upsertTile` via `__arcwardPumpBasinPort`) sample `samplePumpBasinWaterAt`. Fill advances deterministically in O(1) bounded deltas (`MAX_CATCHUP_DELTA_S = 3600 s`, `FILL_DURATION_S = 96 s`) driven by `ringNowS(world.clock)` so pausing (`scale = 0`), accelerating, `real` mode previews, long absences, and `#5052` free-clock resets never regress or double-count inflow.
- **Persistence & rollback:** Stored per ring in `localStorage` under `arcward.pump-basin.v1:<ringKey>` (`save-registry`, `< 350 B`, `4 KiB` cap). Safe against older saves and unsupported vacuum / O'Neill glass-bay rings. Turning off `?flags=pump-basin` or removing the isolated `pump-basin` folders leaves existing saves and core mechanics intact.
