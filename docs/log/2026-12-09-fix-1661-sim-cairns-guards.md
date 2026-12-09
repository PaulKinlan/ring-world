# 2026-12-09 — Fix `#1661`: Guard `sim/cairns` placement, snapshot import, replay & ring reset

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-world` swarm builder)
- **Issue:** `#1661`
- **Branch:** `antigravity/fix-1661-sim-cairns-guards`
- **Owned files touched:**
  - `packages/sim/src/cairns/log.ts`
  - `packages/sim/src/cairns/state.ts`
  - `packages/sim/src/cairns/cairns.test.ts`
  - `docs/log/2026-12-09-fix-1661-sim-cairns-guards.md`

## Root Causes & Changes

1. **Non-finite water depth & tick cooldown bypass (`packages/sim/src/cairns/log.ts`):**
   - `validateCairnPlacement` previously checked `sample.depthM > CAIRN_MAX_WATER_DEPTH_M` and `ctx.tick - ctx.lastPlacedTick < cooldown`. A `NaN` water depth evaluated `NaN > 0.25 === false` (allowing placement on corrupted water samples), and a `NaN` tick evaluated `NaN < cooldown === false` (bypassing cooldown rate limits).
   - Fixed `validateCairnPlacement` to reject `!Number.isFinite(ctx.tick)` as `'cooldown'` and `!Number.isFinite(sample.depthM)` on surface water as `'in-water'`.
2. **`importSnapshot` hardening (`packages/sim/src/cairns/log.ts`):**
   - Added `isValidId` and `isValidSeq` (`Number.isInteger(v) && v >= 1 && v < Number.MAX_SAFE_INTEGER`).
   - Rejected invalid `circumferenceM` (`circumferenceM !== 0 && (!Number.isFinite(circumferenceM) || circumferenceM < 0)`), `nextSeq` / `c.seq` / `op.seq >= Number.MAX_SAFE_INTEGER`, and non-string `author` fields.
   - Validated **all** entries in `snap.ops` (not only the trailing `CAIRN_MAX_OP_HISTORY` window) before retaining the trailing slice so malformed historical ops cannot slip through an import.
3. **Deterministic, obs-quiet `replayCairnOps` (`packages/sim/src/cairns/log.ts`):**
   - Added backward-compatible `emitObs = true` parameter to `applyPlace`, `applyRemove`, and `applyRecharge`.
   - Hardened `replayCairnOps` to safely skip null/malformed ops, sort deterministically by `(seq, id, kindRank: place=0 / recharge=1 / remove=2)` instead of relying on unstable `seq`-only tie-breaking, and pass `emitObs = false` so snapshot/op replays do not pollute live `obs` telemetry.
4. **Reset ring-scoped cairn runtime state on `world.ring === null` (`packages/sim/src/cairns/state.ts`):**
   - `stepCairns` now clears `rt.log`, `rt.lastRing`, `rt.spawnAnchor`, `rt.lastTrailTick`, and `rt.lastBeaconTick` when `!world.ring`, preventing stale cairn state from surviving across a `ring -> null -> ring` transition.

## Verification & Measurements

- **TDD regression test:** Added `#1661` regression test in `packages/sim/src/cairns/cairns.test.ts` (confirmed failing before the fix on `wetOut.ok === true` with `depthM: Number.NaN`, passing after the fix).
- **Unit tests:** `pnpm --filter @arcward/sim exec vitest run --project node src/cairns/cairns.test.ts` — **6/6 PASS** (`258 ms`).
  - Budget measurement (`@arcward/perfkit` `measureBudget`): `idle = 0.127 us/tick` (budget `5 us`, 39× headroom), `active(80) = 1.98 us/tick` (budget `50 us`, 25× headroom).
- **Typecheck:** `pnpm --filter @arcward/sim run typecheck` — **PASS** (`tsc --noEmit`).
- **Lint:** `pnpm --filter @arcward/sim run lint` — **PASS** (`biome check .`, 187 files, 0 errors).
- **Repo checks:** `node tools/check/src/cli.ts` — **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
