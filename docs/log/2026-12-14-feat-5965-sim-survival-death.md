# 2026-12-14 — `sim-survival-death` (`#5965`) — Death, Recovery & Dropped Pack

- **Task:** `#5965` (`docs/tasks/sim-survival-death.md`, Wave 49 M5, `packages/sim`)
- **Branch:** `antigravity/feat-5965-sim-survival-death` (merged `origin/main` at `ad04515c6`, including `#5962` `sim-survival-camps` and `#6050` `@arcward/core` `droppedPack?: { pos: RingPos }`)
- **Design:** `docs/design/75-survival-mode.md` §6 ("Death (SM2)"), `docs/design/27-survival.md`, `docs/design/22-multiplayer.md`

## What changed

1. **Tests first (`packages/sim/src/survival-death/survival-death.test.ts` & `packages/sim/src/worker.test.ts`):**
   - Verified strictly dormant when `?flags=survival` is off.
   - Verified blackout drops carried items (`DroppedPack { id, owner, pos, items, createdS }`) at fall position, keeps worn gear (`warm-cloak`, `insulated-wrap`, `filter-canteen`, `suit-helmet`, `suit-seal`, `survey-lens`, plus any catalog `worn: true` item) and unlocked lenses/suits in `gear`, wakes at camp (`wakePointOf`) or arrival fallback (never in-place at fall site) with ~2/3 needs, and emits `obs.event('survival.death', { cause, address })`.
   - Verified second death replaces the previous uncollected pack (`pack-2` replaces `pack-1`).
   - Verified shared-world owner check (`pickUpDroppedPack(world, playerId)` rejects non-owners / empty IDs) and pack slot/weight bounds (`grantPackItem`-bounded transfer keeps uncollected remainder on the ground until fetched).
   - Verified Option B safe land-strip wake snap, death cause inference (`thirst | hunger | cold | air | fall | hazard`), prototype-safe snapshot round-trips, ring-switch reset, auto-drop system tick budget, and live `startSimWorker` `stepSurvivalDeath` + `'view'` `droppedPack` marker streaming/clearing (and preserving an auto-dropped pack when `handleSurvivalBlackout` wakes afterwards).
2. **Survival death runtime (`packages/sim/src/survival-death/{types,runtime,death,snapshot,step,index,public}.ts`):**
   - `dropPackOnDeath`, `wakeFromBlackout`, `handleSurvivalBlackout`, `pickUpDroppedPack`, `getDroppedPack`, `getDroppedPackViewMarker` (allocation-free cached `{ pos }` marker mirror), `setDeathArrivalPoint`, `setDeathOwner`, `setDeathItemCatalog`, `exportDeathSnapshot`, `importDeathSnapshot`, and `stepSurvivalDeath` / `system` (`order: 231`, strictly after `survival` `order: 230`, zero allocations when alive).
   - Generated public barrel `packages/sim/src/survival-death/public.ts` and exported via `packages/sim/src/index.ts`.
3. **Stage-2 wiring (`survival`, `survival-camps`, `worker.ts`):**
   - Wired `wakePointOf` / `listCamps` / `setArrivalPoint` from `packages/sim/src/survival-camps/public.ts` into `survival-death`.
   - Added `getSurvivalArrivalPos` to `packages/sim/src/survival/system.ts` and removed the `world.view.pos` respawn-in-place fallback from `respawnAtShelter` (updating `packages/sim/src/gear/gear.test.ts` cleared-beacon assertion to expect the arrival point instead of in-place respawn).
   - Wired `stepSurvivalDeath(world)` behind `SIM_SURVIVAL_FLAG` in `packages/sim/src/worker.ts` `tickOnce` and attached `droppedPack?: { pos: RingPos }` on `'view'` messages in `sendView(world)`.

## Verification & Budgets

- `[sim-survival-death] steady tick` (`measureBudget`): `normalised=0.000094 ms/tick` (`raw=0.000116 ms`, `factor=1.24`, budget `0.02 ms`).
- Targeted `@arcward/sim` Vitest (`survival`, `systems-lazy`, `gear`, `survival-death`, `worker`): `5/5` files, `52/52` tests passed.
- Off-GPU full strict check (`--browser=none`) and Metal 3 full strict check receipts posted on `PR #6049`.
