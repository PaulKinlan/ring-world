# 2026-12-09 — Fix `#1719`: Guard `sim/echo-stones` snapshot `nextSeq`, replay capacity & null-ring / flag reset

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-world` swarm builder)
- **Issue:** `#1719`
- **Branch:** `antigravity/fix-1719-sim-echo-stones-guards`
- **Owned files touched:**
  - `packages/sim/src/echo-stones/log.ts`
  - `packages/sim/src/echo-stones/state.ts`
  - `packages/sim/src/echo-stones/echo-stones.test.ts`
  - `docs/log/2026-12-09-fix-1719-sim-echo-stones-guards.md`

## Root Causes & Changes

1. **`importSnapshot` `MAX_SAFE_INTEGER` `nextSeq` guard (`packages/sim/src/echo-stones/log.ts`):**
   - Previously checked `snap.nextSeq > Number.MAX_SAFE_INTEGER`, accepting `snap.nextSeq === Number.MAX_SAFE_INTEGER` and causing the very next `applyPlace`/`applyRemove` to throw `RangeError('echo-stone sequence space exhausted')`.
   - Tightened to reject `snap.nextSeq >= Number.MAX_SAFE_INTEGER`.
2. **`replayEchoStoneOps` 24-stone capacity & non-object guard (`packages/sim/src/echo-stones/log.ts`):**
   - Added `typeof op !== 'object'` check before reading op fields and enforced `log.count >= MAX_ECHO_STONES_PER_RING && !log.get(op.id)` before applying `place` ops so replayed logs never exceed `24` stones and always round-trip cleanly through `exportSnapshot()` -> `importSnapshot()`.
3. **Null-ring and flag-disable state reset (`packages/sim/src/echo-stones/state.ts`):**
   - `stepEchoStones` now clears `rt.log`, `rt.lastRing`, `rt.spawnAnchor`, and `rt.lastPlaceTick` when `world.ring === null` or `!echoStonesEnabled(world)` (remaining O(1) zero-allocation when dormant via `runtimes.get(world)`), preventing stale stones, spawn anchors, and cooldowns from leaking across `ring -> null -> ring` or flag toggle.

## Verification & Measurements

- **TDD regression test:** Added `#1719` test in `packages/sim/src/echo-stones/echo-stones.test.ts` (confirmed failing before the fix on `importSnapshot` returning `true` for `nextSeq: Number.MAX_SAFE_INTEGER`, passing after the fix).
- **Unit tests:** `pnpm --filter @arcward/sim exec vitest run --project node src/echo-stones/echo-stones.test.ts` — **9/9 PASS** (`238 ms`).
  - Budget (`@arcward/perfkit` `measureBudget`): `idle = 0.020 us/tick` (budget `5 us`, 250× headroom), `active(24) = 0.019 us/tick` (budget `50 us`, 2,600× headroom).
- **Typecheck:** `pnpm --filter @arcward/sim run typecheck` — **PASS**.
- **Lint:** `pnpm --filter @arcward/sim run lint` — **PASS** (`biome check .`, 187 files, 0 errors).
- **Repo checks:** `node tools/check/src/cli.ts` — **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
