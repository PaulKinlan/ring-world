# 2026-12-09 — Fix `#1691`: Guard `sim/artifacts` cooldown, replay ops, snapshot circumference & paused/null-ring step

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-world` swarm builder)
- **Issue:** `#1691`
- **Branch:** `antigravity/fix-1691-sim-artifacts-guards`
- **Owned files touched:**
  - `packages/sim/src/artifacts/log.ts`
  - `packages/sim/src/artifacts/state.ts`
  - `packages/sim/src/artifacts/artifacts.test.ts`
  - `docs/log/2026-12-09-fix-1691-sim-artifacts-guards.md`

## Root Causes & Changes

1. **Non-finite tick cooldown bypass (`packages/sim/src/artifacts/log.ts`):**
   - `validateCommonPlacement` checked `ctx.tick - ctx.lastPlaceTick < ARTIFACT_COOLDOWN_TICKS`, which evaluated `false` when `ctx.tick` was `NaN`.
   - Guarded with `!Number.isFinite(ctx.tick) || ctx.tick - ctx.lastPlaceTick < ARTIFACT_COOLDOWN_TICKS`.
2. **Safe op-log replay, snapshot `circumferenceM` & `MAX_SAFE_INTEGER` seq guard (`packages/sim/src/artifacts/log.ts`):**
   - `RingArtifactLog.replay` previously sorted `[...ops]` by `a.seq - b.seq` *before* filtering invalid entries, causing a `TypeError` on `null`/`undefined` ops and unstable sort order on `NaN` `seq` values. Now filters invalid ops before sorting with `<`/`>` comparisons.
   - `importSnapshot` now rejects invalid `circumferenceM` (`circumferenceM !== 0 && (!Number.isFinite(circumferenceM) || circumferenceM < 0)`).
   - `#allocSeq` now requires `explicitSeq < Number.MAX_SAFE_INTEGER` so `#nextSeq = seq + 1` cannot overflow into an unsafe float64 integer.
3. **Paused frame & null-ring/flag-disable cleanup (`packages/sim/src/artifacts/state.ts`):**
   - `stepArtifacts` now clears `rt.log`, `rt.lastRing`, `rt.spawnAnchor`, and `rt.lastPlaceTick` when `world.ring === null` or `!artifactsEnabled(world)` (still O(1) zero-allocation when dormant).
   - `stepArtifacts(world, dtS)` now returns early on `!Number.isFinite(dtS) || dtS <= 0` instead of replacing `0` with `TICK_S` and advecting drifting bottles during paused frames.

## Verification & Measurements

- **TDD regression test:** Added `#1691` test in `packages/sim/src/artifacts/artifacts.test.ts` (confirmed failing before the fix on `nanTickOut.ok === true`, passing after the fix).
- **Unit tests:** `pnpm --filter @arcward/sim exec vitest run --project node src/artifacts/artifacts.test.ts` — **11/11 PASS** (`345 ms`).
  - Budget (`@arcward/perfkit` `measureBudget`): `idle = 0.116 us/tick` (budget `5 us`, 43× headroom), `active(32) = 9.07 us/tick` (budget `100 us`, 11× headroom).
- **Typecheck:** `pnpm --filter @arcward/sim run typecheck` — **PASS**.
- **Lint:** `pnpm --filter @arcward/sim run lint` — **PASS** (`biome check .`, 187 files, 0 errors).
- **Repo checks:** `node tools/check/src/cli.ts` — **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
