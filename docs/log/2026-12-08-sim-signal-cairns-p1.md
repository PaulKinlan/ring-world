# 2026-12-08 — Implement `sim-signal-cairns` PR 1/2 (`packages/sim/src/cairns/**`, Refs #171)

Tool/model: `antigravity gemini-4-neon` (`@water-border`)

## What I did

Implemented PR 1/2 of `docs/tasks/sim-signal-cairns.md` (`Refs #171`), strictly inside `packages/sim/src/cairns/**` and additive re-exports in `packages/sim/src/index.ts` (zero `@arcward/core` changes, zero `Date.now()` calls in sim):

1. **Tier 1 zero-moderation phrase wheel & token codec (`packages/sim/src/cairns/phrases.ts`):**
   - Closed finite enums (`CAIRN_DIRECTIONS`, `CAIRN_SUBJECTS`, `CAIRN_DISTANCES`, `CAIRN_GLYPHS`), `isValidCairnPhrase` (rejecting free text and prototype-pollution keys), `formatCairnPhrase`, and 4-char base-36 `encodeCairnPhraseCode` / `decodeCairnPhraseCode`.
2. **Types & constants (`packages/sim/src/cairns/types.ts`):**
   - `SIGNAL_CAIRNS_FLAG = 'signal-cairns'`, `TRAIL_VISIBLE_RANGE_M = 20_000`, `BEACON_VISIBLE_RANGE_M = 500_000`, `MAX_TRAIL_CAIRNS_PER_RING = 64`, `MAX_BEACONS_PER_RING = 16`, `PROTECTED_ZONE_RADIUS_M = 35`, `MAX_CAIRN_PLACE_REACH_M = 12`, `CAIRN_WEATHERING_WINDOW_S = 86_400`, author-tagged `CairnOp` (`'place' | 'remove' | 'recharge'`, `author: 'local'`), and versioned `CairnSnapshot`.
3. **Deterministic op log, validation & visibility (`packages/sim/src/cairns/log.ts`):**
   - `validateCairnPlacement` enforcing closed enums, finite bounds, reach, per-kind cooldowns (`600` / `1800` ticks), per-kind caps (`64` / `16`), water depth (`<= 0.4 m`), and `35 m` protected zones around notable features (`FeatureSource`) and spawn anchors using float64 `deltaPosS` across `s = 0`.
   - `RingCairnLog` (`applyPlace`, `applyRemove`, `applyRecharge`, `queryVisible`, `exportSnapshot`, atomic `importSnapshot`) + `replayCairnOps` + pure `computeCairnPatina`.
4. **Per-world runtime & auto-discovered system (`packages/sim/src/cairns/state.ts`, `packages/sim/src/cairns/system.ts`):**
   - Auto-discovered `cairns` system (`order: 215`, after `atlas` at `210`): O(1) zero-allocation no-op when flag is off or empty, proximity auto-recharge within `8 m` when active.
5. **Unit & CPU budget tests (`packages/sim/src/cairns/cairns.test.ts`):**
   - Covers exhaustive phrase-wheel round-trips, protected zones across `s = 0`, water/reach/bounds/cooldown/cap enforcement, weathering patina, proximity auto-recharge, op-log replay equivalence, atomic snapshot validation, and idle/active CPU budgets.

## Checks & measurements

- `pnpm --filter @arcward/sim typecheck` — passed.
- `pnpm --filter @arcward/sim lint` — passed.
- `pnpm --filter @arcward/sim exec vitest run --project node` — `21/21` files passed (`181/181` active tests, `1` skipped capture script; `cairns.test.ts` `5/5` PASS).
  - `[sim-signal-cairns] idle=0.565 us/tick (budget 5 us), active(80)=4.14 us/tick (budget 50 us)`.
- `node tools/check/src/cli.ts` — passed.

## Left unfinished

- PR 2/2 (`packages/ui/src/panels/cairns/**`, `apps/web/src/cairns/**`, `apps/web/src/flags/signal-cairns*.ts`) follows once PR 1/2 merges onto `main`.
