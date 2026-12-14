# 2026-12-14 — three-site archaeological expedition (#5985)

Author: [antigravity opus-5.5-high]. Issue #5985 (audit N02, size-L). It builds on #5979, the
connected discovery journey: a Witness / Explanation / Consequence mystery, solvable in any
order, drawn from the ring's real history and real generated sites.

## What was built

### Worldgen: `packages/worldgen/src/lore/expedition/`

Pure and deterministic, with no DOM. The root barrel gains one generated line.

- **`planExpedition(ctx, history, nearPos)`** returns an `ExpeditionPlan` or a clean
  `ExpeditionSkip`. Results are cached per ring context and region.
  - **Region.** The level-6 tile (4,096 m) that holds `nearPos`. Every point of the region gets
    the same plan, so the mystery never depends on where the player started.
  - **Candidates** (`candidates.ts`). Hero landmarks, model ruins and stations (from the
    level-6 tiles overlapping the search circle), and terrain features, all within 2,600 m of
    the region centre.
    - Raw sites are gathered cheaply and sorted nearest the centre first, then by id.
    - Only then is each one grounded and checked. It must be dry (no sea, lake, river or stream
      at the spot), have a standing slope of at most 0.9, lie outside any O'Neill glass window,
      and have |u| ≤ 0.92 of the half-width.
    - Bounded: at most 16 built sites and 4 of each terrain kind.
    - Stable ids come from the generators' own ids or seeds: `hero:…`, `model:<kind>:<seed>`, or
      `feature:<kind>:<s>:<u>`.
  - **Story families** (`families.ts`), tried in this order:
    - `water-loss`: sea-drainage or pump-failure.
    - `hull-breach`: breach.
    - `light-fault`: plate-stall, orbital-precession or rail-quench.
    - `quiet-keepers`: last-maintenance, which every ring has.

    A family is offered only if the ring's history holds its event, so no ring is told of a
    flood, breach or light failure it never had. Each family names which kinds can be its
    Witness and its Consequence. Water-loss also needs the Witness 8–80 m above the
    Consequence, so the water ran downhill and the waterline is believable.
  - **Selection** (`plan.ts`):
    - Score up to 12 × 12 × 12 trios: every pair must be 250 m to 4.5 km apart, close to 1 km
      apart is best, and near the centre is preferred.
    - Walk-check the best 8: no sample every 150 m along any leg may stand in sea or lake water
      deeper than 1.2 m (rivers and streams are fords).
    - If no trio qualifies, fall back to the next family, then skip.
  - **The record** at the Explanation site is `generateSiteInscription` pointed at the
    Consequence, plus the incident's concept and the family's mark. Words about other events
    are dropped, so the record tells one story.
- **`readExpeditionSite(plan, role, known, decoded)`** gives:
  - the evidence, which makes sense alone;
  - the lead (a recurring glyph, the record's arrow, or a landmark seen from the last place),
    with direction words and a rounded distance and no coordinates;
  - one connection line for each other site already found;
  - the resolution once all three are found.

  The record text shows `?` for glyphs the player cannot read yet. The Witness's glyph is
  named only once it is read.

### Web: `apps/web/src/lore-decoder/`

- **`expedition-progress.ts`** is pure. It has no order and is idempotent:
  - `beginExpedition`;
  - `recordExpeditionFind`, which reports `resolvedNow` exactly once per incident;
  - `sanitizeExpeditionRecord`.

  The record is `{incidentId, anchor, found[], resolved, completed[]}`. An incident completed
  before comes back already resolved, so it can never pay out twice.
- **`store.ts`** gains an additive optional field, `expedition`, which is sanitised on load.
- **`expedition-bridge.ts`** handles the lifecycle. It is owned by the journey bridge, so
  `boot.ts` changes by only 5 lines (1050 lines, against a cap of 1061).
  - Opt-in behind the registered experimental flag `?flags=lore-expedition`; see "Flag".
  - Lazy: nothing is planned until the player studies a Builder inscription. That excludes the
    First Light arrival.
  - On a plan, a quiet hint (the existing whisper pill) points to the nearest site.
  - Arrival within 45 m of a site records it, saves it, and shows the clue card. The card is a
    second instance of the existing `clue-ui` card, with a new optional eyebrow and ARIA label.
  - On resolution, exactly once per incident:
    - the record's reward glyphs join the decoded set;
    - one Field Journal entry is pinned;
    - one `lore-clue-discovered` milestone is sent, keyed by the incident id, so the expedition
      journal logs it once per ring.
  - The `arcward:lore-expedition` event carries its state.
- **Persistence.** `boot.ts` `persistProgress` now carries `expedition` (it rebuilt the record
  field by field and would have dropped it).

## Playable seed

**Ring `umber-reach`, class `orbital`** (wrecked; history includes "Sub-crust silt valves
jammed, draining shallow shelf basins into lower sumps", about 1.9 billion years ago). Region
`0:0`, the arrival region. Incident `exp:0:0:water-loss:ev-sea-drainage`, *The drained shelf*.
Cost: 24 candidates, 50 trios scored.

Shared prefix for every address below:
`?t=0.37&look=0,0&class=orbital&radius=1859986.789&width=6000&light=orbital&g=1&flags=lore-expedition`

| Role | Site | Address path |
| --- | --- | --- |
| Arrival | — | `/r/umber-reach/ba-bil/-524.288,0` |
| Witness | peak (`feature:peak:1582:1326`), ground 68.6 m | `/r/umber-reach/ba-bil/-522.706,1.326` |
| Explanation | trailhead spire (`hero:hero:spire:3:-1`), ground 32.8 m | `/r/umber-reach/ba-bil/-521.457,-0.106` |
| Consequence | shoreline (`feature:shore:2606:1326`), ground 6.6 m | `/r/umber-reach/ba-bil/-521.682,1.326` |

### The clues, as a player reads them

**Witness: the peak.**
- *Evidence:* "A level band of crusted mineral runs along the rock of this peak, dead flat,
  like a waterline."
- *Lead, glyph not yet read:* "A carved glyph beside it repeats on a trailhead spire about
  1.9 km starboard and a little spinward, lower down."
- *Lead, once read:* "A carved glyph (Sea) beside it repeats on …"
- *Once the spire is known:* "The record at the trailhead spire logs a failure; this band is the
  waterline it left behind."
- *Once the shore is known:* "The shoreline below is where the water that once stood here went."

**Explanation: the trailhead spire.**
- *Evidence:* "A carved engineering record covers one face of the trailhead spire."
- *Record:*
  - no glyphs read: `? · ? · ? · ?`
  - one glyph read: `Sea · ? · ? · ?`
  - all glyphs read: `Sea · Portward · Collapse · Hazard`
- *Lead:* "The record's carved arrow points portward to a shoreline, about 1.4 km, lower down."
- *Once the peak is known:* "The band at the peak is the old high-water mark this record
  describes."
- *Once the shore is known:* "The shoreline the record points to is the low ground the water
  drained to."

**Consequence: the shoreline.**
- *Evidence:* "Water stands along this shore, 62 m below the peak."
- *Lead:* "Looking back antispinward, the peak can be picked out about 1.0 km, higher up."
- *Once the peak is known:* "The peak stands 62 m higher; its band marks where this water once
  reached."
- *Once the spire is known:* "The record at the trailhead spire names this place: the failure
  sent the water down here."

**Resolution, whatever the order:** "Sub-crust silt valves jammed, draining shallow shelf basins
into lower sumps. The band on the peak is the old waterline, the record on the trailhead spire
logs the failure, and the water now lies at the shoreline, 62 m lower. It happened about 1.9
billion years ago."

**Intended inference:** water once stood as high as the band on the peak. The record logs a
water-works failure and points to the shoreline, which is 62 m lower. So the works failed and
the water drained downhill.

**Reward:** the glyphs `sea` and `fall` (Sea, Collapse) join the decoded set, once.

### Playthrough without coordinates

1. Study any Builder inscription in the region; that starts the expedition.
2. The whisper names the nearest site and its direction. At the spire, the card reads the record
   and its arrow: portward, about 1.4 km, downhill, to a shoreline.
3. Walk portward and down to the shore. The card reads: water 62 m below "the peak". Its lead
   reads: look back antispinward; the peak stands out higher up, about 1 km away.
4. Climb the peak. The mineral band and the glyph beside it close the loop back to the spire.
   The card now gives the resolution, and one journal entry is pinned.

Every direction is a ring direction (spinward, antispinward, portward, starboard) with a rounded
distance and higher-up or lower-down cues. No clue needs sound, colour alone, swimming, or any
interaction underwater. A test guards the words.

## Sparse seed (no valid trio)

**Ring `amber-hollow`, class `bishop`** (failing). Arrival address
`/r/amber-hollow/ba-bil/-131.072,0?t=0.78&look=0,0&class=bishop&radius=1001.316&width=500&light=orbital&g=1`.
The arrival region `0:0` is open sea. The result is
`{skipped: true, reason: 'no-trio', tried: [water-loss, hull-breach, light-fault, quiet-keepers], candidates: 0}`,
so nothing is offered.

**Coverage, from a probe sweep:** 23 of 70 regions have a mystery (7 ring names × 5 classes × 2
regions each). The skips have real causes: open sea, or fewer than two Builder structures in
reach.

## Tests

### Worldgen: `lore/expedition/expedition.test.ts`, 7 tests

- Three distinct, dry, reachable sites outside glass. Their leads form one loop. Every pair is
  250 m to 4.5 km apart, the Witness is above the Consequence, and the record carries the
  incident's glyph.
- The same plan from three points of the region, and from a rebuilt spec, context and history.
  The neighbouring region gets a different incident or a skip.
- The sparse seed skips with `no-trio`; invalid input skips with `invalid-input`.
- A sweep over 3 classes × 4 names × 2 regions: every plan's event exists in its ring's history,
  and pristine or weathered rings only get `quiet-keepers`.
- Clue reading:
  - each clue alone has evidence and a lead, and no connections or resolution;
  - each other site found adds one connection;
  - all three found gives the same resolution from every site;
  - partial decoding shows `?` in the record; the glyph is named only when read.
- Words: no sound, colour, swimming or underwater words, and no coordinates.
- Bench (see below).

### Web: `lore-decoder/expedition.test.ts`, 4 tests

- **All six visit orders**, each with a repeat visit and a JSON reload (store sanitiser) after
  every site, and readings checked with no glyphs decoded. Every order converges on the same
  resolution with exactly one reward.
- **Ring switches** through the memory store keep each ring's progress. The same incident, or one
  completed before, never pays twice. Malformed records are dropped.
- **Bridge.** Without the flag, nothing is planned or stored and no events are sent. With it:
  - nothing is planned before engagement;
  - all three found gives exactly 1 reward, 1 milestone and 4 state events;
  - after a reload and a revisit, still exactly 1 reward.
- **Through the decoder boot.** A saved two-of-three record plus arrival at the Consequence
  resolves the incident. The save has `resolved` and the reward glyphs, with 1 Field Journal
  entry and 1 milestone. Walking the loop again adds nothing.

## Measurements

| What | Where | Result |
| --- | --- | --- |
| Generation, fresh region, terrain caches warm | `measureBudget`, `umber-reach`/orbital, a new region each call | **2.74 ms** per region (budget 25 ms; asserted under 250 ms) |
| Generation, first plan on a ring (cold terrain and water caches) | probe sweep wall-clock | 4–71 ms; playable seed 48–53 ms |
| Repeat query, same region | — | cache hit (no work) |

Default boot does no new world scan. The expedition is off without `?flags=lore-expedition`. With
the flag, it still plans nothing until the player studies an inscription. After a reload with an
active expedition, the plan is rebuilt once, the first time the player arrives near a site
(arrival checks are three distance tests).

## Flag

The expedition is a prototype, so it is opt-in behind a registered **experimental** page flag,
`?flags=lore-expedition`:

- The flag file is `apps/web/src/flags/lore-expedition.ts`, with `stage: 'experimental'`,
  `ownerIssue: 5985`, a Flag Hub listing, and no `apply()`. The default-on `lore-decoder`
  reads the flag.
- The README flags table line is regenerated with `pnpm --filter @arcward/web flags:doc`.

The first draft read an unregistered sub-flag. The `flag-registry-single-source` test rightly
rejected that, because a flag the code reads must be visible in the Flag Hub. Making it
default-on with the decoder, once played, is a choice for the planning agent and Paul.

## Not touched

- `apps/web/src/journal/**`: the expedition journal already dedupes milestones by id.
- `packages/core`, `packages/ui`, `save-registry`, and every other task's files. The only shared
  files touched are the generated worldgen barrel line, the generated README flags line, and a
  short section in design 28.
