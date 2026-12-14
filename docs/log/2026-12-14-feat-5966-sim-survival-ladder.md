# 2026-12-14 — Feat: sim survival ladder (#5966)

**Owner:** `[antigravity opus-5.5-high]`
**Issue:** #5966 · task [`sim-survival-ladder`](../tasks/sim-survival-ladder.md)
**Branch:** `antigravity/feat-5966-sim-survival-ladder`

## What was built

Everything is in `packages/sim/src/survival-ladder/**`, `packages/sim/src/inventory/catalog.ts`,
and one generated line in `packages/sim/src/index.ts`. It all sits behind `?flags=survival`. With
the flag off, every entry point returns at once and changes nothing.

### The ladder (design 75 section 8)

- **Calls:**
  - `ladderStepOf(world)` gives `1..6`.
  - `ladderProgress(world)` gives each rung, whether it is done, the minute it was reached, the
    next rung, and how many stations have been repaired.
  - `stepSurvivalLadder(world)` is the per-tick call.
- **How the rung is decided:**
  - It is read from world state and latched, so it never falls.
  - Rungs are climbed in order. Gear found early (a suit before a camp) counts the moment the
    rungs below it are met.
  - Each new rung emits `survival.ladder_step` with `{ step, id, minutesInSurvival }`.
  - Minutes in survival use the same clock as `survival.camp_made` (the camp runtime's start time
    and active time), with a local start time as a fallback.

| Rung | Met when |
| --- | --- |
| 1 Arrival | Survival is on. `grantArrivalKit(world)` gives a flask and two rations, once per world. |
| 2 First camp | At least one camp on the ring (`listCamps`). |
| 3 Reading the land | The pack holds a `survey-lens` or a `filter-canteen`. |
| 4 Builders' salvage | Anything salvaged (`pack.salvagedCount > 0`), or the pack holds salvage, a builder part or a warm cloak. |
| 5 The network | A transit station repaired with a kit. |
| 6 The edges | The pack holds air-sealed gear: content `airSealed`, or `suit-helmet` / `suit-seal`. |

- **Transit stations (S4):**
  - `repairTransitStation(world, stationId)` uses one `station-repair-kit`, or the built-in
    `transit-relay-kit` until content replaces it. It calls
    `advanceTransitRelay(world, id, 'online')` and records the repair.
  - `transitStationUsable(world, id)` is always true outside survival. Inside survival it is
    true only after a kit repair.
  - Repairs belong to a ring, like the relay state.
- **Test:** a check that each rung's item ids sit at that `ladderStep` in the shipped content.

### Native food and water (design 75 section 4)

**`eat(world, speciesId, { cooked? })`** reads `edibilityOf(ring, speciesId)`:

| Risk as eaten | Feeds | Effect |
| --- | --- | --- |
| 0, safe | `food × 100` nutrition, plus the edible part's water | None |
| 1, upsets the stomach | Half | Ill for 180 s, which costs 8 water |
| 2, poisonous | Nothing | Ill for 420 s, which costs 15 water, 10 food and 20 health |

- Food marked `needsCooking` is one step riskier when eaten raw.
- Standing inside a camp counts as cooking at its fire.
- While already ill, any food gives half.
- The edible part's water comes from content `foraged-<part>`, or from a small built-in table.

**`drink(world, { safety? })`** reads `waterSafetyAt(ring, s, u)` at the player. It first checks
that there is water at the player, using the same check as `drinkFreshwater`:

| Water | With no canteen | With a canteen |
| --- | --- | --- |
| `safe` | Drink | Drink |
| `salt` | Refused | Refused |
| `filter` | Drink, ill (severity 1) | Drink |
| `foul` | Drink, ill (severity 2) | Drink, ill (severity 1) |
| No water here | `no-water` | `no-water` |

**Illness never kills by itself:**
- Its costs never push water or food below 10, or health below 25.
- An effect only lowers a value that is above its floor.
- It never sets `needsRespawn`.
- It emits `survival.ill` with `{ cause, severity }`.
- `survivalIllness(world)` gives the severity and the seconds left.
- Illness is kept in the ladder's own per-world state. `survival/system.ts` and `model.ts` are
  owned by #5965 this wave, so they are not touched; the food and water calls only use their
  public functions (`consumeNativeFood`, `drinkFreshwater`, `getSurvivalState`).

### `catalog.ts`: an adapter over content data

`@arcward/sim` is layer 5 and may not import `@arcward/content` (see `packages/sim/AGENTS.md`).
Adding it would also change `pnpm-lock.yaml`, which is a separate dependencies pull request. So the
content arrives the way `setSurvivalItemCatalog` gets it in `sim-survival-camps`: structurally.

- **Registering content:**
  - The host calls `registerSurvivalContentCatalog(loadSurvivalItems())` once at boot. This is
    `web-survival-start`, #5967.
  - Content items replace built-ins that have the same id.
  - Built-ins the content does not name stay, so old saves and packs still load.
  - The recipe list becomes exactly the content recipes.
  - `resetSurvivalContentCatalog()` goes back to the built-ins.
- **Mapping content onto the pack:**

| Content | Pack |
| --- | --- |
| `hands` station | `hand` |
| `camp`, `workstation` stations | `shelter` (the pack has only two stations) |
| `gear` | `gear` |
| `water` | `ration` |
| `food` | `flora` when it has an edible part, otherwise `ration` |
| `part` | `salvage` |
| `material` that digging yields | `terrain` |
| Other `material` at ladder step 4 or later | `salvage` (step 4 is builders' salvage) |
| Other `material` | `flora` (gathered) |

  - With content registered, digging stone or granite yields content `rock`.
- **Unchanged:** `INVENTORY_ITEMS` and `INVENTORY_RECIPES` keep their exported names. They are
  updated in place, so `pack.ts`, `syncRecipeStatusList` and `survival-camps/store.ts` work
  unchanged.
- **Malformed content changes nothing.** That covers banned ids, bad weights or stacks, unknown
  stations, and recipes naming unknown items.
- **What is left for #5967:** with content not yet registered, the built-in tables stay the
  default. Deleting them (and the duplicate in `apps/web/src/survival/progression.ts`) is
  `web-survival-start`'s job, as the task says, so nothing in `apps/web` changes here.
- **Test data:** the test reads the shipped JSON in `packages/content/src/survival-items/` as plain
  data (`node:fs`, not an import), so the adapter is checked against the real files.

## Verification

- **Tests:** `packages/sim/src/survival-ladder/survival-ladder.test.ts` has 15 tests:
  - dormancy with the flag off;
  - the adapter over all 24 shipped items and 12 recipes;
  - malformed content, and the reset;
  - crafting from content recipes at the right station;
  - all six rungs in order, with gear found early, the S4 kit gate, the latch, and one event per
    rung carrying minutes;
  - rung item ids against content ladder steps;
  - safe food, poisonous food that never kills, an upset stomach, raw versus cooked food, and
    cooking at a camp;
  - safe, salt, filter and foul water, with and without a canteen;
  - reading the water class at the player, and dry ground;
  - the per-tick budget.
- **Budget:** `stepSurvivalLadder` at rung 3 (the worst steady case: rung 4 is checked every tick,
  with a 9-item pack) measures **0.213 µs per tick** raw and normalised (runner factor 1.00). The
  budget is 20 µs (0.02 ms). It was measured with `measureBudget` over 5 rounds of 1,000 calls on
  an M-series Mac, Node, `vitest --project node`.
- `pnpm check` results are recorded on the pull request.
