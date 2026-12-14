# 2026-12-14 — `sim-survival-death` (`#5965`) — Stage 1 (`survival-death` core)

- **Task:** `#5965` (`docs/tasks/sim-survival-death.md`, Wave 49 M5, `packages/sim`)
- **Branch:** `antigravity/feat-5965-sim-survival-death` (staged cleanly from `origin/main` `0b637757a` while `PR #6040` `#5962` and additive `packages/core` `contract` PR finish landing)
- **Design:** `docs/design/75-survival-mode.md` §6 ("Death (SM2)"), `docs/design/27-survival.md`, `docs/design/22-multiplayer.md`

## What changed

1. **Tests first (`packages/sim/src/survival-death/survival-death.test.ts`):**
   - Verified strictly dormant when `?flags=survival` is off.
   - Verified blackout drops carried items (`DroppedPack { id, owner, pos, items, createdS }`) at fall position, keeps worn gear (`warm-cloak`, `insulated-wrap`, `filter-canteen`, `suit-helmet`, `suit-seal`, `survey-lens`, plus any catalog `worn: true` item) and unlocked lenses/suits in `gear`, wakes at camp (`survival.shelterPos`) or arrival fallback (never in-place at fall site) with ~2/3 needs, and emits `obs.event('survival.death', { cause, address })`.
   - Verified second death replaces the previous uncollected pack (`pack-2` replaces `pack-1`).
   - Verified shared-world owner check (`pickUpDroppedPack(world, playerId)` rejects non-owners / empty IDs) and pack slot/weight bounds (`grantPackItem`-bounded transfer keeps uncollected remainder on the ground until fetched).
   - Verified Option B safe land-strip wake snap, death cause inference (`thirst | hunger | cold | air | fall | hazard`), prototype-safe snapshot round-trips, ring-switch reset, and auto-drop system tick budget.
2. **Survival death runtime (`packages/sim/src/survival-death/{types,runtime,death,snapshot,step,index}.ts`):**
   - `dropPackOnDeath`, `wakeFromBlackout`, `handleSurvivalBlackout`, `pickUpDroppedPack`, `getDroppedPack`, `getDroppedPackViewMarker` (allocation-free cached `{ pos }` marker mirror), `setDeathArrivalPoint`, `setDeathOwner`, `setDeathItemCatalog`, `exportDeathSnapshot`, `importDeathSnapshot`, and `stepSurvivalDeath` / `system` (`order: 231`, strictly after `survival` `order: 230`, zero allocations when alive).
3. **Pending Stage-2 integration (once `#5962` `PR #6040` and the `packages/core` `contract` PR merge onto `main`):**
   - Add `packages/sim/src/survival-death/public.ts` and `export * from './survival-death/public.ts'` to `packages/sim/src/index.ts`.
   - Wire `wakePointOf` from `survival-camps`, replace the `world.view.pos` fallback in `packages/sim/src/survival/system.ts` (`respawnAtShelter`), and attach `droppedPack?: { pos: RingPos }` on `worker.ts` `'view'` messages.

## Verification & Budgets

- `pnpm --filter @arcward/sim exec vitest run --project node src/survival-death/survival-death.test.ts`: `6/6` passed in `17ms`.
- `[sim-survival-death] steady tick` (`measureBudget`): `normalised=0.000096 ms/tick` (`raw=0.000103 ms`, `factor=1.07`, budget `0.02 ms`).
- `pnpm --filter @arcward/sim typecheck` & `pnpm exec biome check --write packages/sim/src/survival-death/`: passed (`471` files, `0` fixes).
